// Testes do 12_catalogo_maquinas.sql num PostgreSQL de verdade (PGlite, em memória).
//   node supabase/testes/catalogo.test.mjs
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const ler = n => fs.readFileSync(path.join(aqui, n), 'utf8');
const SQL12 = ler('../12_catalogo_maquinas.sql');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('  FALHA ' + m); } };
const erroDe = async fn => { try { await fn(); return null; } catch (e) { return e; } };

const ADM = '00000000-0000-4000-8000-0000000000ad';
const INS = '00000000-0000-4000-8000-00000000000a';
const T1 = '10000000-0000-4000-8000-000000000001';

const db = new PGlite();
await db.exec(ler('base-esquema.sql'));
await db.exec(ler('base-complemento.sql'));
await db.exec(ler('../09_agenda_avisos_admin.sql'));
const q = (s, p) => db.query(s, p);

async function como(uid, fn) {
  await db.exec('begin');
  try {
    await q(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
    await db.exec('set local role authenticated');
    const r = await fn();
    await db.exec('commit');
    return r;
  } catch (e) {
    await db.exec('rollback');
    throw e;
  }
}
const rpc = (uid, sql, p) => como(uid, async () => (await q(sql, p)).rows[0]);

// Dados como estão hoje em produção: fabricantes e modelos sem ligação, um treinamento usando GENIE e GS-1930
await db.exec(`
  insert into auth.users (id, email) values ('${ADM}', 'adm@kimtechmanutencao.com.br'), ('${INS}', 'joaquim@kimtechmanutencao.com.br');
  insert into public.perfis (id, nome, papel, ativo) values ('${ADM}', 'ADM', 'admin', true), ('${INS}', 'JOAQUIM', 'instrutor', true);
  insert into public.fabricantes (nome) values ('Genie'), ('JLG'), ('Skyjack');
  insert into public.maquinas (modelo) values ('GS-1930'), ('450AJ');
  insert into public.treinamentos (id, instrutor_id, instrutor_nome, cliente, local_treinamento, cidade, uf, data_treinamento, enviado_em)
    values ('${T1}', '${INS}', 'JOAQUIM', 'ACME', 'PATIO', 'FORTALEZA', 'CE', '2026-11-20', now());
  insert into public.treinamento_fabricantes values ('${T1}', (select id from public.fabricantes where nome = 'Genie'));
  insert into public.treinamento_maquinas values ('${T1}', (select id from public.maquinas where modelo = 'GS-1930'));
`);

console.log('1) Instalação');
let e = await erroDe(() => db.exec(SQL12));
ok(!e, '12 roda sem erro' + (e ? ': ' + e.message : ''));
e = await erroDe(() => db.exec(SQL12));
ok(!e, '12 roda de novo sem erro' + (e ? ': ' + e.message : ''));
const cols = (await q(`select table_name, column_name from information_schema.columns where table_schema = 'public' and table_name in ('fabricantes','maquinas')`)).rows.map(r => r.table_name + '.' + r.column_name);
ok(['fabricantes.ativo', 'maquinas.fabricante_id', 'maquinas.tipo', 'maquinas.ativo'].every(c => cols.includes(c)), 'colunas novas criadas');
ok((await q(`select count(*)::int n from public.fabricantes where ativo`)).rows[0].n === 3, 'registros antigos continuam (e ativos)');

console.log('2) Leitura e permissões');
const lidos = await como(INS, async () => (await q(`select nome from public.fabricantes order by nome`)).rows.map(r => r.nome));
ok(lidos.join(',') === 'Genie,JLG,Skyjack', 'instrutor lê os fabricantes');
e = await erroDe(() => como(INS, () => q(`insert into public.fabricantes (nome) values ('Haulotte')`)));
ok(!!e, 'instrutor NÃO grava direto na tabela');
e = await erroDe(() => rpc(INS, `select public.admin_fabricante_salvar($1) r`, [{ nome: 'Haulotte' }]));
ok(e && /administrador/i.test(e.message), 'instrutor NÃO usa as funções do painel');
e = await erroDe(() => rpc(null, `select public.admin_catalogo() r`));
ok(!!e, 'sem login: recusado');

console.log('3) Fabricantes');
let r = (await rpc(ADM, `select public.admin_fabricante_salvar($1) r`, [{ nome: '  Haulotte   Group ' }])).r;
ok(r.ok && r.id, 'cria fabricante');
const hau = r.id;
ok((await q(`select nome from public.fabricantes where id = $1`, [hau])).rows[0].nome === 'Haulotte Group', 'nome limpo (espaços)');
e = await erroDe(() => rpc(ADM, `select public.admin_fabricante_salvar($1) r`, [{ nome: 'genie' }]));
ok(e && /já está cadastrado/.test(e.message), 'recusa fabricante repetido (maiúsculas/minúsculas)');
r = (await rpc(ADM, `select public.admin_fabricante_salvar($1) r`, [{ id: hau, nome: 'Haulotte', ativo: false }])).r;
ok(r.ok, 'altera e desativa');
ok((await q(`select ativo from public.fabricantes where id = $1`, [hau])).rows[0].ativo === false, 'desativado gravado');
e = await erroDe(() => rpc(ADM, `select public.admin_fabricante_salvar($1) r`, [{ nome: '   ' }]));
ok(e && /Informe o nome/.test(e.message), 'nome vazio recusado');

console.log('4) Modelos');
const genie = (await q(`select id from public.fabricantes where nome = 'Genie'`)).rows[0].id;
r = (await rpc(ADM, `select public.admin_modelo_salvar($1) r`, [{ modelo: 'gs-2632', fabricante_id: genie, tipo: 'Tesoura' }])).r;
ok(r.ok, 'cria modelo ligado ao fabricante');
const m = (await q(`select modelo, fabricante_id, tipo, ativo from public.maquinas where id = $1`, [r.id])).rows[0];
ok(m.modelo === 'GS-2632' && Number(m.fabricante_id) === Number(genie) && m.tipo === 'Tesoura' && m.ativo, 'modelo em MAIÚSCULAS, fabricante e tipo gravados');
const gs1930 = (await q(`select id from public.maquinas where modelo = 'GS-1930'`)).rows[0].id;
r = (await rpc(ADM, `select public.admin_modelo_salvar($1) r`, [{ id: gs1930, modelo: 'GS-1930', fabricante_id: genie, tipo: 'Tesoura' }])).r;
ok(r.ok, 'modelo antigo ganha fabricante');
e = await erroDe(() => rpc(ADM, `select public.admin_modelo_salvar($1) r`, [{ modelo: 'GS-1930' }]));
ok(e && /já está cadastrado/.test(e.message), 'recusa modelo repetido');
e = await erroDe(() => rpc(ADM, `select public.admin_modelo_salvar($1) r`, [{ modelo: 'X1', fabricante_id: 999999 }]));
ok(e && /Fabricante não encontrado/.test(e.message), 'fabricante inexistente recusado');

console.log('5) Lista do painel');
const cat = (await rpc(ADM, `select public.admin_catalogo() r`)).r;
const fg = cat.fabricantes.find(f => f.nome === 'Genie');
ok(cat.fabricantes.length === 4 && fg && fg.treinamentos === 1, 'fabricantes com contagem de treinamentos');
const mg = cat.modelos.find(x => x.modelo === 'GS-1930');
ok(mg && mg.treinamentos === 1 && Number(mg.fabricante_id) === Number(genie), 'modelos com fabricante e contagem');

console.log('6) Excluir');
e = await erroDe(() => rpc(ADM, `select public.admin_catalogo_excluir('modelo', $1) r`, [gs1930]));
ok(e && /Desative em vez de excluir/.test(e.message), 'modelo usado em treinamento NÃO é excluído');
e = await erroDe(() => rpc(ADM, `select public.admin_catalogo_excluir('fabricante', $1) r`, [genie]));
ok(e && /Desative em vez de excluir/.test(e.message), 'fabricante usado em treinamento NÃO é excluído');
const x1 = (await rpc(ADM, `select public.admin_modelo_salvar($1) r`, [{ modelo: 'APAGAR-1', fabricante_id: hau }])).r.id;
r = (await rpc(ADM, `select public.admin_catalogo_excluir('fabricante', $1) r`, [hau])).r;
ok(r.ok, 'fabricante sem uso é excluído');
ok((await q(`select fabricante_id from public.maquinas where id = $1`, [x1])).rows[0].fabricante_id === null, 'modelos dele ficam sem fabricante');
r = (await rpc(ADM, `select public.admin_catalogo_excluir('modelo', $1) r`, [x1])).r;
ok(r.ok && !(await q(`select 1 from public.maquinas where id = $1`, [x1])).rows.length, 'modelo sem uso é excluído');

console.log(`\nResultado: ${pass} ok, ${fail} falha(s)`);
if (fail) process.exit(1);
