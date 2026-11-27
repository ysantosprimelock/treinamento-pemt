// Testes da Edge Function gerenciar-instrutor, com o Supabase (Auth + REST) simulado.
// Rodar: npm run test:instrutor
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'instr-')), 'f.mjs');
fs.copyFileSync(path.join(aqui, '../functions/gerenciar-instrutor/index.ts'), tmp);
const F = await import(pathToFileURL(tmp).href);

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FALHA', m); } };

// ---- Supabase falso ----
const SEGREDO = 'sb_secret_teste';
function supabase() {
  const s = {
    usuarios: new Map([['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', email: 'adm@x.com', user_metadata: { nome: 'ADM' } }],
                       ['11111111-1111-1111-1111-111111111111', { id: '11111111-1111-1111-1111-111111111111', email: 'joao@kimtech.com.br', user_metadata: { nome: 'JOAO' } }]]),
    perfis: new Map([['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', { papel: 'admin', ativo: true }], ['11111111-1111-1111-1111-111111111111', { papel: 'instrutor', ativo: true }]]),
    tokens: { 'tk-admin': 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'tk-instrutor': '11111111-1111-1111-1111-111111111111' },
    senhas: {}, banidos: new Set(), chamadasAdmin: 0
  };
  const resp = (corpo, status = 200) => new Response(corpo === null ? null : JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });
  s.fetch = async (url, op = {}) => {
    const u = new URL(url);
    const h = op.headers || {};
    const tokenUsuario = (h.Authorization || '').replace('Bearer ', '');
    const ehAdminApi = h.apikey === SEGREDO && tokenUsuario === SEGREDO;
    if (u.pathname === '/auth/v1/user') {
      const id = s.tokens[tokenUsuario];
      return id ? resp(s.usuarios.get(id)) : resp({ msg: 'invalid JWT' }, 401);
    }
    if (u.pathname === '/rest/v1/rpc/is_admin') {
      const id = s.tokens[tokenUsuario];
      return resp(!!id && s.perfis.get(id).papel === 'admin' && s.perfis.get(id).ativo);
    }
    if (u.pathname.startsWith('/auth/v1/admin/users')) {
      if (!ehAdminApi) return resp({ msg: 'not admin' }, 403);
      s.chamadasAdmin++;
      const id = u.pathname.split('/')[5];
      const corpo = op.body ? JSON.parse(op.body) : {};
      if (op.method === 'POST') {
        if ([...s.usuarios.values()].some(x => x.email === corpo.email)) return resp({ msg: 'A user with this email address has already been registered' }, 422);
        const novo = { id: '22222222-2222-2222-2222-22222222222' + s.usuarios.size, email: corpo.email, user_metadata: corpo.user_metadata };
        s.usuarios.set(novo.id, novo); s.senhas[novo.id] = corpo.password;
        s.perfis.set(novo.id, { papel: 'instrutor', ativo: true, nome: corpo.user_metadata.nome.toLowerCase() }); // gatilho handle_new_user
        return resp(novo);
      }
      const x = s.usuarios.get(id);
      if (!x) return resp({ msg: 'User not found' }, 404);
      if (op.method === 'PUT') {
        if (corpo.password) s.senhas[id] = corpo.password;
        if (corpo.user_metadata) x.user_metadata = corpo.user_metadata;
        if (corpo.ban_duration) { if (corpo.ban_duration === 'none') s.banidos.delete(id); else s.banidos.add(id); }
      }
      return resp(x);
    }
    if (u.pathname === '/rest/v1/perfis' && op.method === 'PATCH') {
      if (!ehAdminApi) return resp({ msg: 'rls' }, 403);
      const id = u.searchParams.get('id').replace('eq.', '');
      Object.assign(s.perfis.get(id), JSON.parse(op.body));
      return resp(null, 204);
    }
    return resp({ msg: 'rota desconhecida ' + u.pathname }, 404);
  };
  return s;
}
const ENV = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_SERVICE_ROLE_KEY: SEGREDO, SUPABASE_ANON_KEY: 'pub' };
const env = k => ENV[k];
const pedir = (sb, token, corpo, metodo = 'POST') => F.tratar(new Request('https://proj.supabase.co/functions/v1/gerenciar-instrutor', {
  method: metodo, headers: { Authorization: token ? 'Bearer ' + token : '', apikey: 'pub', 'Content-Type': 'application/json' }, body: metodo === 'POST' ? JSON.stringify(corpo) : undefined
}), env, sb.fetch).then(async r => ({ status: r.status, j: await r.json().catch(() => null) }));

console.log('Senha provisória');
const senhas = new Set(Array.from({ length: 200 }, () => F.senhaProvisoria()));
ok(senhas.size === 200, '200 senhas geradas, todas diferentes');
ok([...senhas].every(x => /^[A-HJ-NP-Za-hj-np-z2-9]{4}-[A-HJ-NP-Za-hj-np-z2-9]{4}-[A-HJ-NP-Za-hj-np-z2-9]{4}$/.test(x)), 'formato ABCD-EFGH-JKLM sem 0/O/1/l/I');

console.log('\nSegurança');
let sb = supabase();
let r = await pedir(sb, null, { acao: 'criar', nome: 'x', login: 'x@y.com' });
ok(r.status === 401, 'sem login: 401');
r = await pedir(sb, 'tk-falso', { acao: 'criar', nome: 'Maria', login: 'maria@kimtech.com.br' });
ok(r.status === 401, 'token inválido: 401');
r = await pedir(sb, 'tk-instrutor', { acao: 'criar', nome: 'Maria', login: 'maria@kimtech.com.br' });
ok(r.status === 403 && sb.chamadasAdmin === 0, 'instrutor (não admin) é recusado antes de tocar no Auth');
r = await pedir(sb, 'tk-admin', null, 'GET');
ok(r.status === 405, 'só aceita POST');
ok((await F.tratar(new Request('https://x', { method: 'OPTIONS' }), env, sb.fetch)).status === 200, 'OPTIONS (CORS) responde');
r = await F.tratar(new Request('https://x', { method: 'POST', headers: { Authorization: 'Bearer tk-admin' }, body: '{}' }), k => (k === 'SUPABASE_URL' ? ENV.SUPABASE_URL : ''), sb.fetch).then(x => x.status);
ok(r === 500, 'sem chave secreta configurada: erro claro (500)');

console.log('\nCriar instrutor');
r = await pedir(sb, 'tk-admin', { acao: 'criar', nome: '  maria  da   silva ', login: ' Maria.Silva@KimtechManutencao.com.br ' });
ok(r.status === 200 && r.j.ok && r.j.login === 'maria.silva@kimtechmanutencao.com.br', 'admin cria o login (e-mail normalizado)');
const nova = [...sb.usuarios.values()].find(x => x.email === 'maria.silva@kimtechmanutencao.com.br');
ok(sb.senhas[nova.id] === r.j.senha && nova.user_metadata.trocar_senha === true, 'senha provisória aplicada e troca obrigatória no 1º acesso');
ok(sb.perfis.get(nova.id).nome === 'MARIA DA SILVA' && sb.perfis.get(nova.id).ativo, 'perfil com nome em maiúsculas e ativo');
r = await pedir(sb, 'tk-admin', { acao: 'criar', nome: 'Outra', login: 'maria.silva@kimtechmanutencao.com.br' });
ok(r.status === 409 && /Já existe/.test(r.j.erro), 'login repetido: mensagem clara');
r = await pedir(sb, 'tk-admin', { acao: 'criar', nome: 'Z', login: 'sem-arroba' });
ok(r.status === 400, 'dados inválidos: 400');

console.log('\nSenha provisória nova');
r = await pedir(sb, 'tk-admin', { acao: 'senha', usuario_id: '11111111-1111-1111-1111-111111111111' });
ok(r.status === 200 && sb.senhas['11111111-1111-1111-1111-111111111111'] === r.j.senha, 'admin gera nova senha para o instrutor');
ok(sb.usuarios.get('11111111-1111-1111-1111-111111111111').user_metadata.nome === 'JOAO' && sb.usuarios.get('11111111-1111-1111-1111-111111111111').user_metadata.trocar_senha === true,
  'mantém o nome e marca a troca obrigatória');
r = await pedir(sb, 'tk-admin', { acao: 'senha', usuario_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' });
ok(r.status === 400, 'admin não troca a própria senha por aqui (evita se trancar fora)');
r = await pedir(sb, 'tk-admin', { acao: 'senha', usuario_id: "1' or 1=1" });
ok(r.status === 400, 'id inválido: 400');

console.log('\nDesativar / reativar');
r = await pedir(sb, 'tk-admin', { acao: 'ativo', usuario_id: '11111111-1111-1111-1111-111111111111', ativo: false });
ok(r.status === 200 && sb.banidos.has('11111111-1111-1111-1111-111111111111') && sb.perfis.get('11111111-1111-1111-1111-111111111111').ativo === false, 'desativa: login bloqueado e perfil inativo');
r = await pedir(sb, 'tk-admin', { acao: 'ativo', usuario_id: '11111111-1111-1111-1111-111111111111', ativo: true });
ok(r.status === 200 && !sb.banidos.has('11111111-1111-1111-1111-111111111111') && sb.perfis.get('11111111-1111-1111-1111-111111111111').ativo === true, 'reativa');
r = await pedir(sb, 'tk-admin', { acao: 'ativo', usuario_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', ativo: false });
ok(r.status === 400, 'admin não desativa a si mesmo');
r = await pedir(sb, 'tk-admin', { acao: 'apagar_tudo' });
ok(r.status === 400, 'ação desconhecida: 400');

console.log(`\n${pass} ok, ${fail} falha(s)`);
process.exit(fail ? 1 : 0);
