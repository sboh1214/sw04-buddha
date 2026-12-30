import type { FullConfig } from '@playwright/test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import globalSetup from '../../e2e/global-setup';

// No child, database or HTTP request. The fixture resolves only after the native worker
// has verified the connected database and role (seed-opening-e2e-fixture.test.ts).
const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  seedEvidence: vi.fn(),
  close: vi.fn(),
  newContext: vi.fn(),
  dispose: vi.fn(),
  signIn: vi.fn(),
  configure: vi.fn(),
  prepareProfile: vi.fn(),
}));

vi.mock('@playwright/test', () => ({ request: { newContext: mocks.newContext } }));
vi.mock('../../e2e/seed-opening-fixture', () => ({ seedOpeningFixture: mocks.open }));
vi.mock('../../e2e/helpers', () => ({
  signInSeedAdmin: mocks.signIn,
  ensureDisputeWindow: mocks.configure,
  ensureStartCoin: mocks.configure,
  ensureRegrantSettings: mocks.configure,
  ensureOrderSettings: mocks.configure,
  ensureGenerationOff: mocks.configure,
  ensureAdminAlertsOn: mocks.configure,
  ensureCategoryTree: mocks.configure,
  awaitOwnStartGrant: mocks.configure,
}));
vi.mock('../../e2e/market-maker-setup', () => ({
  marketMakerE2eProfile: () => 'regression',
  prepareMarketMakerTestProfile: mocks.prepareProfile,
}));

const config = { metadata: {}, projects: [] } as unknown as FullConfig;

describe('Playwright global setup (#437)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.open.mockResolvedValue({ seedEvidence: mocks.seedEvidence, close: mocks.close });
    mocks.newContext.mockResolvedValue({ dispose: mocks.dispose });
  });

  it('waits for fixture validation before login, settings, treasury or evidence writes', async () => {
    const ready = Promise.withResolvers<never>();
    mocks.open.mockReturnValueOnce(ready.promise);
    const setup = globalSetup(config);
    expect(mocks.open).toHaveBeenCalledOnce();
    expect(mocks.newContext).not.toHaveBeenCalled();
    ready.reject(new Error('database or role mismatch'));
    await expect(setup).rejects.toThrow('database or role mismatch');
    expect(mocks.newContext).not.toHaveBeenCalled();
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.configure).not.toHaveBeenCalled();
    expect(mocks.prepareProfile).not.toHaveBeenCalled();
    expect(mocks.seedEvidence).not.toHaveBeenCalled();
  });

  it('seeds the example once after successful profile setup and closes the checked fixture', async () => {
    await globalSetup(config);
    expect(mocks.open).toHaveBeenCalledOnce();
    expect(mocks.signIn).toHaveBeenCalledOnce();
    expect(mocks.prepareProfile).toHaveBeenCalledBefore(mocks.seedEvidence);
    expect(mocks.seedEvidence).toHaveBeenCalledOnce();
    expect(mocks.seedEvidence).toHaveBeenCalledBefore(mocks.close);
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });

  it('closes the checked fixture without inserting evidence if profile setup fails', async () => {
    mocks.prepareProfile.mockRejectedValueOnce(new Error('profile conflict'));
    await expect(globalSetup(config)).rejects.toThrow('profile conflict');
    expect(mocks.seedEvidence).not.toHaveBeenCalled();
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });
});
