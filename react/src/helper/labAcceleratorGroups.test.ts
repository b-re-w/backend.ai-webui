import {
  arrangeLabAccelerators,
  pairReservedAndSpot,
} from './labAcceleratorGroups';
import { describe, expect, it } from 'vitest';

const slot = (key: string, title: string, used = 0, total = Infinity) => ({
  key,
  title,
  displayUnit: key,
  used,
  total,
});

const slots = [
  slot('cuda.device', 'GPU'),
  slot('cuda-pro6000.shares', 'PRO 6000'),
  slot('cuda-pro6000-spot.shares', 'PRO 6000 Spot'),
  slot('cuda-pro6000-spot.device', 'PRO 6000 Spot', 1),
  slot('cuda-pro5000.shares', 'PRO 5000', 0.5),
  slot('cuda-pro5000-spot.shares', 'PRO 5000 Spot'),
  slot('cuda-a6000.shares', 'A6000'),
];

const scalingGroups = {
  secondary: { remaining: { 'cuda-pro5000.shares': '1' }, using: {} },
  primary: { remaining: { 'cuda-pro6000.shares': '2' }, using: {} },
  console: { remaining: { 'cuda-a6000.shares': '0' }, using: {} },
};

describe('arrangeLabAccelerators', () => {
  const layout = arrangeLabAccelerators(slots, scalingGroups, [
    'primary',
    'secondary',
    'console',
  ]);

  it('groups models by resource group in the configured order', () => {
    expect(layout.servers.map((s) => s.name)).toEqual([
      'primary',
      'secondary',
      '',
    ]);
  });

  it('splits reserved and spot and merges the device twin', () => {
    const primary = layout.servers[0];
    expect(primary.reserved.map((m) => m.title)).toEqual(['PRO 6000']);
    expect(primary.spot).toEqual([
      expect.objectContaining({ title: 'PRO 6000 Spot', used: 1 }),
    ]);
  });

  it('puts the spot slot with its reserved model', () => {
    expect(layout.servers[1].spot.map((m) => m.title)).toEqual([
      'PRO 5000 Spot',
    ]);
  });

  it('keeps models no group reports in an unnamed group', () => {
    expect(layout.servers[2].reserved.map((m) => m.title)).toEqual(['A6000']);
  });

  it('keeps a generic slot that some group has capacity for', () => {
    const layout = arrangeLabAccelerators([slot('cuda.device', 'GPU', 0)], {
      primary: { remaining: { 'cuda.device': '2' }, using: {} },
    });
    expect(layout.others.map((s) => s.key)).toEqual(['cuda.device']);
  });

  it('drops generic slots that are not in use', () => {
    expect(layout.others).toEqual([]);
    const used = arrangeLabAccelerators([slot('cuda.device', 'GPU', 1)], {});
    expect(used.others.map((s) => s.key)).toEqual(['cuda.device']);
  });
});

describe('arrangeLabAccelerators with agent capacity', () => {
  // Other users hold all of A6000 (console) and PRO 5000 72GB (primary): the user's own
  // remaining and usage are 0 there, so only the agents say where the models live.
  const all = [
    slot('cuda-a6000.shares', 'A6000'),
    slot('cuda-pro5000-72.shares', 'PRO 5000 72GB'),
    slot('cuda-pro6000.shares', 'PRO 6000'),
  ];
  const zero = (key: string) => ({ remaining: { [key]: '0' }, using: {} });
  const groups = {
    console: zero('cuda-a6000.shares'),
    primary: {
      remaining: { 'cuda-pro5000-72.shares': '0', 'cuda-pro6000.shares': '2' },
      using: {},
    },
  };
  const capacity = {
    console: { 'cuda-a6000.shares': '1', 'cuda-pro6000.shares': '0' },
    primary: { 'cuda-pro5000-72.shares': '2', 'cuda-pro6000.shares': '2' },
  };

  it('places a fully taken model in the group that has it', () => {
    const layout = arrangeLabAccelerators(
      all,
      groups,
      ['primary', 'console'],
      capacity,
    );
    expect(layout.servers.map((s) => s.name)).toEqual(['primary', 'console']);
    expect(layout.servers[0].reserved.map((m) => m.title)).toEqual([
      'PRO 5000 72GB',
      'PRO 6000',
    ]);
    expect(layout.servers[1].reserved.map((m) => m.title)).toEqual(['A6000']);
  });

  it('falls back to the unnamed group without capacity data', () => {
    const layout = arrangeLabAccelerators(all, groups, ['primary', 'console']);
    expect(layout.servers.find((s) => s.name === '')?.reserved).toHaveLength(2);
  });

  it('uses used / (using + remaining) as the denominator in that group', () => {
    const layout = arrangeLabAccelerators(
      [slot('cuda-a6000.shares', 'A6000', 0.5)],
      {
        console: {
          remaining: { 'cuda-a6000.shares': '0' },
          using: { 'cuda-a6000.shares': '0.5' },
        },
      },
      [],
      { console: { 'cuda-a6000.shares': '1' } },
    );
    expect(layout.servers[0].reserved[0]).toEqual(
      expect.objectContaining({ used: 0.5, total: 0.5 }),
    );
  });
});

describe('pairReservedAndSpot', () => {
  it('puts a model and its spot slot on one row', () => {
    const layout = arrangeLabAccelerators(slots, scalingGroups, ['primary']);
    const rows = pairReservedAndSpot(layout.servers[0]);
    expect(rows).toEqual([
      expect.objectContaining({
        model: 'pro6000',
        title: 'PRO 6000',
        reserved: expect.objectContaining({ used: 0 }),
        spot: expect.objectContaining({ used: 1 }),
      }),
    ]);
  });
});

describe('open amount as the denominator', () => {
  it('uses what the user uses plus what is left in the group when there is no limit', () => {
    const layout = arrangeLabAccelerators(
      [
        slot('cuda-pro6000.shares', 'PRO 6000', 2),
        slot('cuda-pro6000-spot.shares', 'PRO 6000 Spot', 0),
      ],
      {
        primary: {
          using: { 'cuda-pro6000.shares': '2' },
          remaining: {
            'cuda-pro6000.shares': '0',
            'cuda-pro6000-spot.shares': '1.5',
          },
        },
      },
    );
    const primary = layout.servers[0];
    expect(primary.reserved[0]).toEqual(
      expect.objectContaining({ used: 2, total: 2 }),
    );
    expect(primary.spot[0]).toEqual(
      expect.objectContaining({ used: 0, total: 1.5 }),
    );
  });
});
