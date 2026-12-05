// Roda todos os testes em sequência (cada um é um processo separado).
import { spawnSync } from 'node:child_process';

const testes = ['t0_regressao', 't1_destino', 't2_folego', 't3_praca', 't5_recados', 't6_revez', 't7_catastrofe', 't8_anon'];
let falhou = 0;
for (const t of testes) {
    const r = spawnSync(process.execPath, [`${t}.mjs`], { stdio: 'inherit' });
    if (r.status !== 0) { falhou++; console.log(`\n>>> ${t} FALHOU (saída ${r.status})\n`); }
}
console.log(falhou ? `\n${falhou} arquivo(s) de teste com falha.` : '\nTodos os testes passaram.');
process.exit(falhou ? 1 : 0);
