// @ts-nocheck
// =====================================================================
// Supabase Edge Function: gerenciar-instrutor
// Painel admin -> criar instrutor, gerar senha provisória e ativar/desativar,
// SEM depender de e-mail (os logins @kimtechmanutencao.com.br não têm caixa de entrada).
//
// Segurança:
//   * Só responde para quem está logado E é administrador (confere is_admin() com o login de quem chamou).
//   * A chave secreta fica só aqui dentro do Supabase. O site nunca a vê.
//   * A senha provisória aparece uma única vez na resposta; no primeiro acesso o app obriga a trocar.
//
// Segredos/variáveis:
//   SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY já existem em toda Edge Function.
//   SB_SECRET_KEY (opcional): use se o projeto tiver desligado as chaves antigas (service_role) —
//   cole a mesma chave secreta (sb_secret_...) usada no Apps Script.
//
// Ações (POST, corpo JSON):
//   { acao: 'criar',  nome, login }            -> { ok, id, login, senha }
//   { acao: 'senha',  usuario_id }             -> { ok, senha }
//   { acao: 'ativo',  usuario_id, ativo }      -> { ok }
// =====================================================================

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (corpo, status = 200) => new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// Sem letras/números que se confundem ao ditar (0/O, 1/l/I). Formato ABCD-EFGH-JKLM: fácil de passar por WhatsApp.
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
export function senhaProvisoria(aleatorio = n => crypto.getRandomValues(new Uint8Array(n))) {
  const out = [];
  while (out.length < 12) {
    for (const b of aleatorio(24)) {
      if (b < 256 - (256 % ALFABETO.length)) out.push(ALFABETO[b % ALFABETO.length]); // sem viés
      if (out.length === 12) break;
    }
  }
  const s = out.join('');
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

export const loginValido = s => /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(s) && s.length <= 120;
const uuidValido = s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''));

// env: função que lê um segredo/variável (Deno.env.get no Supabase)
export async function tratar(req, env, fetchFn = fetch) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ erro: 'Use POST.' }, 405);

  const base = String(env('SUPABASE_URL') || '').replace(/\/+$/, '');
  const segredo = env('SB_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!base || !segredo) return json({ erro: 'Função sem a chave secreta do Supabase (SUPABASE_SERVICE_ROLE_KEY ou SB_SECRET_KEY).' }, 500);

  // 1. Quem está chamando precisa ser administrador
  const autorizacao = req.headers.get('Authorization') || '';
  const apikey = req.headers.get('apikey') || env('SUPABASE_ANON_KEY') || '';
  if (!/^Bearer\s+\S+/.test(autorizacao)) return json({ erro: 'Entre no painel novamente.' }, 401);
  const rEu = await fetchFn(`${base}/auth/v1/user`, { headers: { apikey, Authorization: autorizacao } });
  if (!rEu.ok) return json({ erro: 'Sessão expirada. Entre no painel novamente.' }, 401);
  const eu = await rEu.json();
  const rAdm = await fetchFn(`${base}/rest/v1/rpc/is_admin`, {
    method: 'POST', headers: { apikey, Authorization: autorizacao, 'Content-Type': 'application/json' }, body: '{}'
  });
  if (!rAdm.ok || (await rAdm.json()) !== true) return json({ erro: 'Acesso restrito ao administrador.' }, 403);

  let p;
  try { p = await req.json(); } catch { return json({ erro: 'Pedido inválido.' }, 400); }
  const admin = { apikey: segredo, Authorization: `Bearer ${segredo}`, 'Content-Type': 'application/json' };
  const authAdmin = (caminho, opcoes = {}) => fetchFn(`${base}/auth/v1/admin/users${caminho}`, { ...opcoes, headers: admin });
  const erroDe = async r => { try { const j = await r.json(); return j.msg || j.message || j.error_description || j.error || `HTTP ${r.status}`; } catch { return `HTTP ${r.status}`; } };

  // 2. Ações
  if (p.acao === 'criar') {
    const nome = String(p.nome || '').replace(/\s+/g, ' ').trim().toLocaleUpperCase('pt-BR');
    const login = String(p.login || '').trim().toLowerCase();
    if (nome.length < 2 || nome.length > 120) return json({ erro: 'Informe o nome do instrutor.' }, 400);
    if (!loginValido(login)) return json({ erro: 'Login inválido. Use o formato nome@kimtechmanutencao.com.br.' }, 400);
    const senha = senhaProvisoria();
    const r = await authAdmin('', {
      method: 'POST',
      body: JSON.stringify({ email: login, password: senha, email_confirm: true, user_metadata: { nome, trocar_senha: true } })
    });
    if (!r.ok) {
      const msg = await erroDe(r);
      if (r.status === 422 || /already|registered|exists/i.test(msg)) return json({ erro: 'Já existe um login com esse e-mail.' }, 409);
      return json({ erro: 'Não foi possível criar o login: ' + msg }, 502);
    }
    const u = await r.json();
    // O perfil é criado pelo gatilho handle_new_user; garante o nome em maiúsculas e ativo
    await fetchFn(`${base}/rest/v1/perfis?id=eq.${u.id}`, { method: 'PATCH', headers: { ...admin, Prefer: 'return=minimal' }, body: JSON.stringify({ nome, ativo: true }) });
    return json({ ok: true, id: u.id, login, senha });
  }

  if (p.acao === 'senha' || p.acao === 'ativo') {
    if (!uuidValido(p.usuario_id)) return json({ erro: 'Instrutor inválido.' }, 400);
    if (p.usuario_id === eu.id) return json({ erro: 'Use outro administrador para alterar o seu próprio acesso.' }, 400);
    const rU = await authAdmin(`/${p.usuario_id}`);
    if (!rU.ok) return json({ erro: 'Instrutor não encontrado.' }, 404);
    const u = await rU.json();

    if (p.acao === 'senha') {
      const senha = senhaProvisoria();
      const r = await authAdmin(`/${p.usuario_id}`, {
        method: 'PUT',
        body: JSON.stringify({ password: senha, user_metadata: { ...(u.user_metadata || {}), trocar_senha: true } })
      });
      if (!r.ok) return json({ erro: 'Não foi possível gerar a senha: ' + (await erroDe(r)) }, 502);
      return json({ ok: true, senha });
    }

    const ativo = p.ativo === true;
    const r = await authAdmin(`/${p.usuario_id}`, { method: 'PUT', body: JSON.stringify({ ban_duration: ativo ? 'none' : '876000h' }) });
    if (!r.ok) return json({ erro: 'Não foi possível alterar o acesso: ' + (await erroDe(r)) }, 502);
    const rP = await fetchFn(`${base}/rest/v1/perfis?id=eq.${p.usuario_id}`, { method: 'PATCH', headers: { ...admin, Prefer: 'return=minimal' }, body: JSON.stringify({ ativo }) });
    if (!rP.ok) return json({ erro: 'Login alterado, mas o perfil não: ' + (await erroDe(rP)) }, 502);
    return json({ ok: true });
  }

  return json({ erro: 'Ação desconhecida.' }, 400);
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  Deno.serve(req => tratar(req, k => Deno.env.get(k)).catch(e => json({ erro: String((e && e.message) || e) }, 500)));
}
