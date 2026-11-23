import { acquireBestFix, type Fix } from '../gpsFixCore';

type FixSpec = { accuracy: number | null; timestamp?: number };

// updates: 구독이 흘려줄 업데이트. 타이머는 등록만 받고 테스트가 직접 울린다.
function setup(updates: FixSpec[], options: { watchError?: Error; errorAfterUpdates?: Error } = {}) {
  const state = { watchStarted: false, removed: false };
  const timers: { callback: () => void; ms: number; cancelled: boolean }[] = [];
  let index = 0;

  const deps = {
    watch: async (onFix: (fix: Fix) => void, onError: (error: unknown) => void) => {
      state.watchStarted = true;
      if (options.watchError) throw options.watchError;
      Promise.resolve().then(() => {
        updates.forEach((spec) => onFix({ latitude: 37 + index++, longitude: 127, accuracy: spec.accuracy, timestamp: spec.timestamp }));
        if (options.errorAfterUpdates) onError(options.errorAfterUpdates);
      });
      return { remove: () => { state.removed = true; } };
    },
    setTimer: (callback: () => void, ms: number) => {
      const timer = { callback, ms, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    },
    now: () => 0,
    log: () => {},
  };
  const fireActiveTimer = () => timers.filter((timer) => !timer.cancelled).pop()?.callback();
  return { deps, state, timers, fireActiveTimer };
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('acquireBestFix', () => {
  it('첫 측정이 50m 이하면 바로 확정하고 구독을 끊는다', async () => {
    const { deps, state } = setup([{ accuracy: 50 }, { accuracy: 10 }]);
    const fix = await acquireBestFix(deps, 't');
    expect(fix.latitude).toBe(37);
    expect(state.removed).toBe(true);
  });

  it('50m 초과면 이어서 받고 기준을 넘는 값이 나오면 즉시 확정한다', async () => {
    const { deps, state } = setup([{ accuracy: 80 }, { accuracy: 30 }, { accuracy: 10 }]);
    const fix = await acquireBestFix(deps, 't');
    expect(fix.latitude).toBe(38);
    expect(fix.accuracy).toBe(30);
    expect(state.removed).toBe(true);
  });

  it('끝까지 기준을 못 넘으면 총 3회까지만 받고 가장 정확한 값을 쓴다', async () => {
    const { deps, state } = setup([{ accuracy: 80 }, { accuracy: 60 }, { accuracy: 90 }, { accuracy: 5 }]);
    const fix = await acquireBestFix(deps, 't');
    expect(fix.accuracy).toBe(60);
    expect(fix.latitude).toBe(38);
    expect(state.removed).toBe(true);
  });

  it('첫 값이 가장 정확했다면 뒤의 나쁜 값 대신 첫 값을 쓴다', async () => {
    const { deps } = setup([{ accuracy: 70 }, { accuracy: 120 }, { accuracy: 100 }]);
    const fix = await acquireBestFix(deps, 't');
    expect(fix.latitude).toBe(37);
  });

  it('accuracy가 null이면 모르는 값이라 계속 받는다', async () => {
    const { deps } = setup([{ accuracy: null }, { accuracy: 40 }]);
    const fix = await acquireBestFix(deps, 't');
    expect(fix.accuracy).toBe(40);
  });

  it('전부 null이면 가장 마지막 측정값을 쓴다', async () => {
    const { deps } = setup([{ accuracy: null }, { accuracy: null }, { accuracy: null }]);
    const fix = await acquireBestFix(deps, 't');
    expect(fix.latitude).toBe(39);
  });

  it('accuracy가 같으면 더 최신 측정을 쓴다', async () => {
    const { deps } = setup([{ accuracy: 60 }, { accuracy: 60 }, { accuracy: 60 }]);
    const fix = await acquireBestFix(deps, 't');
    expect(fix.latitude).toBe(39);
  });

  it('timestamp가 늘지 않은 업데이트(직전 값 재생)는 측정으로 세지 않는다', async () => {
    const { deps } = setup([
      { accuracy: 80, timestamp: 1000 },
      { accuracy: 10, timestamp: 1000 },
      { accuracy: 20, timestamp: 900 },
      { accuracy: 30, timestamp: 3000 },
    ]);
    const fix = await acquireBestFix(deps, 't');
    expect(fix.accuracy).toBe(30);
    expect(fix.latitude).toBe(40);
  });

  it('첫 업데이트가 15초 안에 안 오면 타임아웃으로 던지고 구독을 끊는다', async () => {
    const { deps, state, timers, fireActiveTimer } = setup([]);
    const result = acquireBestFix(deps, 't');
    await flush();
    expect(timers[0].ms).toBe(15000);
    fireActiveTimer();
    await expect(result).rejects.toThrow('timeout after 15000ms');
    expect(state.removed).toBe(true);
  });

  it('첫 업데이트 뒤엔 남은 시간으로 20초 상한 타이머를 다시 걸고, 울리면 그때까지의 최선 값으로 끝낸다', async () => {
    const { deps, state, timers, fireActiveTimer } = setup([{ accuracy: 80 }]);
    const result = acquireBestFix(deps, 't');
    await flush();
    expect(timers[0].cancelled).toBe(true);
    expect(timers[1].ms).toBe(20000);
    fireActiveTimer();
    const fix = await result;
    expect(fix.latitude).toBe(37);
    expect(state.removed).toBe(true);
  });

  it('구독을 시작하지 못하면 던진다', async () => {
    const { deps } = setup([], { watchError: new Error('권한 없음') });
    await expect(acquireBestFix(deps, 't')).rejects.toThrow('권한 없음');
  });

  it('측정을 받은 뒤 구독이 오류를 내면 그때까지의 최선 값을 쓴다', async () => {
    const { deps } = setup([{ accuracy: 80 }, { accuracy: 60 }], { errorAfterUpdates: new Error('GPS 끊김') });
    const fix = await acquireBestFix(deps, 't');
    expect(fix.accuracy).toBe(60);
  });

  it('측정 없이 구독이 오류를 내면 던진다', async () => {
    const { deps } = setup([], { errorAfterUpdates: new Error('GPS 끊김') });
    await expect(acquireBestFix(deps, 't')).rejects.toThrow('GPS 끊김');
  });
});
