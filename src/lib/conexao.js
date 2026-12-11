// "Online" do navegador só diz que o aparelho tem rede, não que a internet funciona
// (sinal fraco, Wi-Fi da obra sem internet). Aqui a conexão é conferida de verdade com uma
// chamada curta ao servidor; sem resposta em poucos segundos, o app trabalha como sem internet.
export async function servidorResponde(url, chave, { ms = 6000, f = typeof fetch === 'function' ? fetch : null } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (!f) return false;
  const ctl = new AbortController();
  const limite = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await f(`${url}/auth/v1/health`, { headers: { apikey: chave }, signal: ctl.signal, cache: 'no-store' });
    return r.status < 500; // qualquer resposta do servidor = há internet
  } catch {
    return false;
  } finally {
    clearTimeout(limite);
  }
}

// Promessa com prazo: resolve com "padrao" se demorar mais que ms
export function comPrazo(promessa, ms, padrao) {
  let h;
  return Promise.race([
    Promise.resolve(promessa).finally(() => clearTimeout(h)),
    new Promise(ok => { h = setTimeout(() => ok(padrao), ms); })
  ]);
}
