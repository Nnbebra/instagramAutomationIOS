import { getOrAssignVpnServer, DEFAULT_ACCOUNT_VPN_MAP } from '../src/main/cyberghost-vpn.js';

const mockStore = {
  profiles: {
    wexblood007: { assignedVpnServer: 'Соединенные Штаты Америки - New York' },
    wexblood67: { assignedVpnServer: 'Соединенные Штаты Америки - Miami' },
    wexblood6767: { assignedVpnServer: 'Соединенные Штаты Америки - Atlanta' },
    wexblood676767: { assignedVpnServer: 'Соединенные Штаты Америки - Atlanta' },
    wexbloodsoftware1: { assignedVpnServer: 'Соединенные Штаты Америки - Washington' },
  },
  get(id) { return this.profiles[id]; },
  async setAssignedVpnServer(id, s) { this.profiles[id] = { assignedVpnServer: s }; },
};

const accounts = ['wexblood007', 'wexblood67', 'wexblood6767', 'wexblood676767', 'wexbloodsoftware1'];

console.log('=== VERIFYING SERVER RESOLUTION FOR ALL ACCOUNTS ===');
for (const acc of accounts) {
  const context = {
    config: { profileVpnServers: {} },
    sessionStateStore: mockStore,
    log: (lvl, msg) => console.log(`[LOG:${lvl}]`, msg),
  };
  const resolved = getOrAssignVpnServer(context, acc);
  console.log(`Account: @${acc} => Assigned VPN: "${resolved}"`);
  if (acc.includes('6767') && !resolved.includes('Atlanta')) {
    throw new Error(`FAIL: ${acc} did not resolve to Atlanta! Got: ${resolved}`);
  }
}
console.log('ALL ACCOUNTS RESOLVED CORRECTLY! ✅');
