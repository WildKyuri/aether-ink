import { expect, it, vi } from 'vitest';
import { atomicWrite } from '../src/main/fs-repository';
import { SettingsService } from '../src/main/settings-service';

vi.mock('../src/main/fs-repository', () => ({ atomicWrite: vi.fn() }));

it('saves overlapping updates in order and keeps the last committed settings after a write failure', async () => {
  const write = vi.mocked(atomicWrite);
  let finishFirstWrite!: () => void;
  const firstWrite = new Promise<void>(resolve => { finishFirstWrite = resolve; });
  write.mockReturnValueOnce(firstWrite).mockResolvedValue(undefined);
  const settings = new SettingsService('/virtual/settings.json');
  const writing = settings.update({ writingMode: 'classic' });
  const tool = settings.update({ penSize: 4 });
  await Promise.resolve();
  expect(write).toHaveBeenCalledTimes(1);
  expect(settings.get()).toMatchObject({ writingMode: 'precision', penSize: 2 });
  finishFirstWrite();
  await Promise.all([writing, tool]);
  expect(JSON.parse(write.mock.lastCall![1])).toMatchObject({ writingMode: 'classic', penSize: 4 });

  write.mockRejectedValueOnce(new Error('disk unavailable'));
  await expect(settings.update({ writingSmoothing: 0.8 })).rejects.toThrow('disk unavailable');
  expect(settings.get().writingSmoothing).toBe(0);
  await expect(settings.update({ writingPressureCurve: 1.2 })).resolves.toMatchObject({
    writingMode: 'classic', penSize: 4, writingSmoothing: 0, writingPressureCurve: 1.2,
  });
});
