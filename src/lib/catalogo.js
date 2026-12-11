// Cadastros de apoio (fabricantes, modelos e clientes), guardados no aparelho para usar sem internet.
// O admin mantém fabricantes e modelos no painel (SQL 12). O app baixa ao entrar e sempre que a
// internet volta; sem internet, usa a última lista guardada. O instrutor também pode digitar um
// fabricante ou modelo que não está na lista: ele vai junto no envio e aparece no painel.

// Banco sem o SQL 12 (sem as colunas ativo/fabricante_id): usa a consulta antiga
const semColuna = e => e && (e.code === '42703' || e.code === 'PGRST204' || /column .* does not exist|could not find the .* column/i.test(e.message || ''));

export async function baixarListas(supabase) {
  let [fab, maq] = await Promise.all([
    supabase.from('fabricantes').select('id, nome, ativo').order('nome'),
    supabase.from('maquinas').select('modelo, fabricante_id, ativo').order('modelo')
  ]);
  if (semColuna(fab.error) || semColuna(maq.error)) {
    [fab, maq] = await Promise.all([
      supabase.from('fabricantes').select('id, nome').order('nome'),
      supabase.from('maquinas').select('modelo').order('modelo')
    ]);
  }
  const cli = await supabase.from('clientes').select('nome').order('nome');
  const erro = fab.error || maq.error || cli.error;
  if (erro) throw erro;
  return montarListas(fab.data || [], maq.data || [], cli.data || []);
}

// Junta as linhas do banco no formato usado pelo app
export function montarListas(fabricantes, modelos, clientes = []) {
  const ativos = fabricantes.filter(f => f.ativo !== false);
  const nomeDe = Object.fromEntries(fabricantes.map(f => [f.id, f]));
  const porFabricante = {};
  const maquinas = [];
  for (const m of modelos) {
    if (m.ativo === false) continue;
    const f = m.fabricante_id != null ? nomeDe[m.fabricante_id] : null;
    if (f && f.ativo === false) continue; // fabricante desativado: some com os modelos dele
    maquinas.push(m.modelo);
    if (f) (porFabricante[f.nome] = porFabricante[f.nome] || []).push(m.modelo);
  }
  return { fabricantes: ativos.map(f => f.nome), maquinas, clientes: clientes.map(c => c.nome), porFabricante, em: Date.now() };
}
