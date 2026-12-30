import { runLocalBatch } from './localBatch';

describe('runLocalBatch', () => {
  it('continues with remaining sessions after a failure and reports each failure', async () => {
    const attempted: number[] = [];
    const failed: number[] = [];
    const failures = await runLocalBatch(3, async index => {
      attempted.push(index);
      if (index === 1) throw new Error('session failed');
    }, { onFailure: index => failed.push(index) });
    expect(attempted).toEqual([0, 1, 2]);
    expect(failed).toEqual([1]);
    expect(failures).toBe(1);
  });

  it('keeps running remaining sessions when the failure reporter throws', async () => {
    const attempted: number[] = [];
    const failures = await runLocalBatch(3, async index => {
      attempted.push(index);
      if (index === 0) throw new Error('session failed');
    }, { onFailure: () => { throw new Error('reporter failed'); } });
    expect(attempted).toEqual([0, 1, 2]);
    expect(failures).toBe(1);
  });

  it('stops before the next session when shutdown is requested', async () => {
    let stopping = false;
    const attempted: number[] = [];
    const failures = await runLocalBatch(3, async index => {
      attempted.push(index);
      stopping = true;
    }, { shouldStop: () => stopping });
    expect(attempted).toEqual([0]);
    expect(failures).toBe(0);
  });
});
