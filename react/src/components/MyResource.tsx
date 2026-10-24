/**
 @license
 Copyright (c) 2015-2026 Lablup Inc. All rights reserved.
 */
import {
  arrangeLabAccelerators,
  pairReservedAndSpot,
} from '../helper/labAcceleratorGroups';
import { useSuspendedBackendaiClient } from '../hooks';
import { ResourceSlotName, useResourceSlotsDetails } from '../hooks/backendai';
import { useSuspenseTanQuery } from '../hooks/reactQueryAlias';
import { useCurrentProjectValue } from '../hooks/useCurrentProject';
import { useResourceLimitAndRemaining } from '../hooks/useResourceLimitAndRemaining';
import { LabAcceleratorTable } from './LabAcceleratorTable';
import { theme } from 'antd';
import {
  BAIBoardItemTitle,
  BAIFlex,
  BAIFlexProps,
  ResourceStatistics,
  convertToNumber,
  processMemoryValue,
  BAIFetchKeyButton,
  useFetchKey,
} from 'backend.ai-ui';
import * as _ from 'lodash-es';
import { ReactNode, useTransition } from 'react';
import { Trans, useTranslation } from 'react-i18next';

interface MyResourceProps extends BAIFlexProps {
  fetchKey?: string;
  refetching?: boolean;
  extra?: ReactNode;
}

const MyResource: React.FC<MyResourceProps> = ({
  fetchKey,
  refetching,
  extra,
  ...props
}) => {
  'use memo';
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const currentProject = useCurrentProjectValue();

  const [internalFetchKey, updateInternalFetchKey] = useFetchKey();
  const [isPending, startTransition] = useTransition();
  if (!currentProject.name) {
    throw new Error('Project name is required for MyResource');
  }
  const [
    {
      checkPresetInfo,
      resourceLimitsWithoutResourceGroup,
      remainingWithoutResourceGroup,
    },
  ] = useResourceLimitAndRemaining({
    currentProjectName: currentProject.name,
    ignorePerContainerConfig: true,
    fetchKey: `${fetchKey}${internalFetchKey}`,
  });

  const resourceSlotsDetails = useResourceSlotsDetails();
  const baiClient = useSuspendedBackendaiClient();

  // Lab: where each slot type exists, from the agents of the resource groups the user may use.
  // Unlike check-presets this does not depend on what other users hold. Normal users can list
  // agents only when the manager has `hide-agents = false`; otherwise this is null.
  const { data: groupCapacity } = useSuspenseTanQuery<Record<
    string,
    Record<string, number>
  > | null>({
    queryKey: ['MyResource', 'groupCapacity', internalFetchKey, fetchKey],
    queryFn: async () => {
      try {
        const result = await baiClient.query(
          `query { agent_summary_list(limit: 1000, offset: 0, status: "ALIVE") {
            items { scaling_group available_slots }
          } }`,
          {},
        );
        const capacity: Record<string, Record<string, number>> = {};
        for (const agent of result?.agent_summary_list?.items ?? []) {
          const slots = JSON.parse(agent.available_slots ?? '{}');
          const group = (capacity[agent.scaling_group] ??= {});
          for (const [key, value] of Object.entries(slots)) {
            group[key] = (group[key] ?? 0) + (Number(value) || 0);
          }
        }
        return capacity;
      } catch {
        return null;
      }
    },
    staleTime: 0,
  });

  const resourceData = (() => {
    // A failed request is a no-data state, not zero usage across every slot.
    if (!checkPresetInfo) {
      return { cpu: null, memory: null, accelerators: [] };
    }

    // Every `keypair_using` read below defaults to 0: the payload omits slots
    // the keypair holds no allocation for, and `convertToNumber` would read
    // that absence as unlimited. Only limits are unlimited when absent.
    const cpuSlot = resourceSlotsDetails?.resourceSlotsInRG?.['cpu'];
    const memSlot = resourceSlotsDetails?.resourceSlotsInRG?.['mem'];

    const cpuData = cpuSlot
      ? {
          used: {
            current: convertToNumber(checkPresetInfo.keypair_using.cpu ?? 0),
            total: convertToNumber(resourceLimitsWithoutResourceGroup.cpu?.max),
          },
          free: {
            current: convertToNumber(remainingWithoutResourceGroup.cpu),
            total: convertToNumber(resourceLimitsWithoutResourceGroup.cpu?.max),
          },
          metadata: {
            title: cpuSlot.human_readable_name,
            displayUnit: cpuSlot.display_unit,
          },
        }
      : null;

    const memoryData = memSlot
      ? {
          used: {
            current: processMemoryValue(
              checkPresetInfo.keypair_using.mem ?? 0,
              memSlot.display_unit,
            ),
            total: processMemoryValue(
              resourceLimitsWithoutResourceGroup.mem?.max,
              memSlot.display_unit,
            ),
          },
          free: {
            current: processMemoryValue(
              remainingWithoutResourceGroup.mem,
              memSlot.display_unit,
            ),
            total: processMemoryValue(
              resourceLimitsWithoutResourceGroup.mem?.max,
              memSlot.display_unit,
            ),
          },
          metadata: {
            title: memSlot.human_readable_name,
            displayUnit: memSlot.display_unit,
          },
        }
      : null;

    const accelerators = _.compact(
      _.map(
        _.omit(resourceSlotsDetails?.resourceSlotsInRG, ['cpu', 'mem']),
        (resourceSlot, key) => {
          if (!resourceSlot) return null;

          return {
            key,
            used: {
              current: convertToNumber(
                checkPresetInfo.keypair_using[key as ResourceSlotName] ?? 0,
              ),
              total: convertToNumber(
                resourceLimitsWithoutResourceGroup.accelerators[key]?.max,
              ),
            },
            free: {
              current: convertToNumber(
                remainingWithoutResourceGroup.accelerators[key],
              ),
              total: convertToNumber(
                resourceLimitsWithoutResourceGroup.accelerators[key]?.max,
              ),
            },
            metadata: {
              title: resourceSlot.human_readable_name,
              displayUnit: resourceSlot.display_unit,
            },
          };
        },
      ),
    );

    return { cpu: cpuData, memory: memoryData, accelerators };
  })();

  // Lab: accelerators by server, each split into reserved and spot.
  const labLayout = arrangeLabAccelerators(
    _.map(resourceData.accelerators, (acc) => ({
      key: acc.key,
      title: acc.metadata.title,
      displayUnit: acc.metadata.displayUnit,
      used: acc.used.current,
      total: acc.used.total,
    })),
    checkPresetInfo?.scaling_groups,
    baiClient?._config?.resourceGroupOrder,
    groupCapacity,
  );
  return (
    <BAIFlex
      direction="column"
      align="stretch"
      style={{
        paddingInline: token.paddingXL,
        paddingBottom: token.padding,
        ...props.style,
      }}
      {..._.omit(props, ['style'])}
    >
      <BAIBoardItemTitle
        title={t('webui.menu.MyResources')}
        tooltip={<Trans i18nKey={'webui.menu.MyResourcesDescription'} />}
        extra={
          <BAIFlex gap={'xs'}>
            <BAIFetchKeyButton
              size="small"
              loading={isPending || refetching}
              value=""
              onChange={() => {
                startTransition(() => {
                  updateInternalFetchKey();
                });
              }}
              variant="link"
              color="default"
            />
            {extra}
          </BAIFlex>
        }
      />

      {/* Lab: usage numbers in the theme success color, the way ResourceStatistics draws its
          free view: the free display is fed the used amounts. */}
      <ResourceStatistics
        resourceData={{
          cpu: resourceData.cpu && {
            ...resourceData.cpu,
            free: resourceData.cpu.used,
          },
          memory: resourceData.memory && {
            ...resourceData.memory,
            free: resourceData.memory.used,
          },
          accelerators: _.map(
            _.filter(resourceData.accelerators, (acc) =>
              _.some(labLayout.others, (other) => other.key === acc.key),
            ),
            (acc) => ({ ...acc, free: acc.used }),
          ),
        }}
        displayType="free"
        progressMode="normal"
      />
      <div style={{ marginTop: token.marginSM }}>
        <LabAcceleratorTable
          accent
          servers={labLayout.servers.map((server) => ({
            name: server.name,
            rows: pairReservedAndSpot(server),
          }))}
          otherServersLabel={t('labgpu.OtherServers')}
        />
      </div>
    </BAIFlex>
  );
};

export default MyResource;
