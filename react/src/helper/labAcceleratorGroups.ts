/**
 @license
 Copyright (c) 2015-2026 Lablup Inc. All rights reserved.
 */
/**
 * Lab addition: arrange the per-model accelerator slots of the labgpu plugin
 * (`cuda-<model>.shares`, `cuda-<model>-spot.shares`, and their `.device` twins)
 * by server (resource group), each split into reserved and spot. Generic slots
 * such as `cuda.device` are dropped unless the user is using them.
 */
import * as _ from 'lodash-es';

const LAB_SLOT = /^cuda-(.+?)(-spot)?\.(shares|device)$/;

export interface LabAcceleratorSlot {
  key: string;
  title: string;
  displayUnit: string;
  used: number;
  total: number;
}

export interface LabAcceleratorModel {
  key: string; // first slot key of the model, stable for React keys
  title: string;
  displayUnit: string;
  used: number;
  total: number;
}

export interface LabAcceleratorServer {
  name: string; // resource group name, '' for models no group reports
  reserved: LabAcceleratorModel[];
  spot: LabAcceleratorModel[];
}

export interface LabAcceleratorLayout {
  servers: LabAcceleratorServer[];
  others: LabAcceleratorSlot[]; // non-lab slots still in use
}

interface ScalingGroupSlots {
  using?: Record<string, unknown>;
  remaining?: Record<string, unknown>;
}

const toNumber = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/**
 * @param slots accelerator slots visible to the user
 * @param scalingGroups check-presets `scaling_groups`: a model belongs to the
 *   group that has capacity left for it or where the user is using it
 * @param order preferred resource group order (`resourceGroupOrder`)
 * @param groupCapacity slot capacity per resource group from the agents there
 *   (sum of `available_slots`). It tells where a slot type exists no matter
 *   how much of it other users hold; when missing, a model is placed by the
 *   user's own remaining or usage in check-presets, which misplaces a model
 *   whose capacity is fully taken by others.
 */
export function arrangeLabAccelerators(
  slots: LabAcceleratorSlot[],
  scalingGroups: Record<string, ScalingGroupSlots> | null | undefined,
  order: ReadonlyArray<string> = [],
  groupCapacity?: Record<string, Record<string, unknown>> | null,
): LabAcceleratorLayout {
  const hasCapacity = (group: string, key: string) =>
    toNumber(groupCapacity?.[group]?.[key]) > 0;
  // A slot exists when some resource group has capacity for it (or it is in use); with no group
  // data, when its own total says so. Slot types a group merely knows by name (capacity 0) are
  // not devices anyone has, so they are left out.
  const exists = (slot: LabAcceleratorSlot) =>
    scalingGroups
      ? _.some(
          scalingGroups,
          (group, name) =>
            toNumber(group?.remaining?.[slot.key]) > 0 ||
            toNumber(group?.using?.[slot.key]) > 0 ||
            hasCapacity(name, slot.key),
        )
      : Number.isFinite(slot.total) && slot.total > 0;
  const models = new Map<
    string,
    { model: string; spot: boolean } & LabAcceleratorModel & {
        keys: string[];
      }
  >();
  const others: LabAcceleratorSlot[] = [];
  for (const slot of slots) {
    const match = slot.key.match(LAB_SLOT);
    if (!match) {
      if (slot.used > 0 || exists(slot)) others.push(slot);
      continue;
    }
    const [, model, spotSuffix, kind] = match;
    const id = `${model}${spotSuffix ?? ''}`;
    const entry = models.get(id);
    if (!entry) {
      models.set(id, {
        model,
        spot: !!spotSuffix,
        key: slot.key,
        keys: [slot.key],
        title: slot.title,
        displayUnit: slot.displayUnit,
        used: slot.used,
        total: slot.total,
      });
      continue;
    }
    // `.shares` and `.device` of one model are the same GPUs in GPU units.
    entry.keys.push(slot.key);
    entry.used += slot.used;
    if (kind === 'shares') {
      entry.title = slot.title;
      entry.displayUnit = slot.displayUnit;
    }
    entry.total = Math.max(entry.total, slot.total);
  }

  const groupNames = _.sortBy(
    _.union(_.keys(scalingGroups ?? {}), _.keys(groupCapacity ?? {})),
    [
      (name) => {
        const index = order.indexOf(name);
        return index < 0 ? Number.MAX_SAFE_INTEGER : index;
      },
      (name) => name,
    ],
  );
  // Where the agents have the slot wins; the user's own remaining or usage is the fallback
  // when agents cannot be listed (or none in the group has it).
  const groupOf = (keys: string[]) =>
    _.find(groupNames, (name) => keys.some((key) => hasCapacity(name, key))) ??
    _.find(groupNames, (name) =>
      keys.some(
        (key) =>
          toNumber(scalingGroups?.[name]?.remaining?.[key]) > 0 ||
          toNumber(scalingGroups?.[name]?.using?.[key]) > 0,
      ),
    );

  // A spot slot follows its reserved model, which still reports capacity
  // while nothing is lent.
  const byModel = _.groupBy([...models.values()], (entry) => entry.model);
  const servers = new Map<string, LabAcceleratorServer>();
  for (const name of [...groupNames, '']) {
    servers.set(name, { name, reserved: [], spot: [] });
  }
  for (const entries of _.values(byModel)) {
    const group = groupOf(_.flatMap(entries, (entry) => entry.keys)) ?? '';
    for (const entry of entries) {
      const model: LabAcceleratorModel = _.pick(entry, [
        'key',
        'title',
        'displayUnit',
        'used',
        'total',
      ]);
      // Without a finite limit, the denominator is what is open to the user in that group:
      // what they use there plus what they could still take (check-presets using + remaining).
      const groupSlots = group ? scalingGroups?.[group] : undefined;
      if (!Number.isFinite(model.total) && groupSlots) {
        model.total = _.sumBy(
          entry.keys,
          (key) =>
            toNumber(groupSlots.using?.[key]) +
            toNumber(groupSlots.remaining?.[key]),
        );
      }
      servers.get(group)![entry.spot ? 'spot' : 'reserved'].push(model);
    }
  }
  return {
    servers: [...servers.values()]
      .map((server) => ({
        ...server,
        reserved: _.sortBy(server.reserved, 'title'),
        spot: _.sortBy(server.spot, 'title'),
      }))
      .filter((server) => server.reserved.length + server.spot.length > 0),
    others,
  };
}

export interface LabAcceleratorRow {
  model: string; // e.g. "pro6000"
  title: string; // reserved model name, e.g. "PRO 6000"
  reserved: LabAcceleratorModel | null;
  spot: LabAcceleratorModel | null;
}

/** A server's models as rows with their reserved and spot slots side by side. */
export function pairReservedAndSpot(
  server: LabAcceleratorServer,
): LabAcceleratorRow[] {
  const rows = new Map<string, LabAcceleratorRow>();
  const row = (key: string, title: string) => {
    const model = key.match(LAB_SLOT)?.[1] ?? key;
    if (!rows.has(model)) {
      rows.set(model, { model, title, reserved: null, spot: null });
    }
    return rows.get(model)!;
  };
  for (const m of server.reserved) {
    const r = row(m.key, m.title);
    r.reserved = m;
    r.title = m.title;
  }
  for (const m of server.spot) {
    row(m.key, m.title.replace(/\s*Spot$/i, '')).spot = m;
  }
  return _.sortBy([...rows.values()], 'title');
}
