// Cadastro de fabricantes e modelos (plataformas e máquinas). O app do instrutor baixa esta lista ao
// entrar e usa sem internet: ao marcar um fabricante, aparecem os modelos dele para tocar.
// Precisa do SQL 12 (12_catalogo_maquinas.sql).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Janela, Erro } from './comum.jsx';

const TIPOS = ['Tesoura', 'Articulada', 'Telescópica', 'Mastro vertical', 'Aranha (spider)', 'Empilhadeira', 'Manipulador telescópico', 'Outro'];
const SEM = 'sem';
const FALTA_SQL12 = 'O banco ainda não tem o cadastro de máquinas. Rode o arquivo 12_catalogo_maquinas.sql no Supabase (SQL Editor) e recarregue esta página.';
const nk = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const faltaSql = e => e && (['PGRST202', '42883'].includes(e.code) || /admin_catalogo|could not find the function/i.test(e.message || ''));

function FormFabricante({ inicial, aoSalvar, aoFechar }) {
  const [nome, setNome] = useState(inicial.nome || '');
  const [ativo, setAtivo] = useState(inicial.ativo !== false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');
  async function salvar(e) {
    e.preventDefault();
    setOcupado(true); setErro('');
    try { await aoSalvar({ id: inicial.id, nome, ativo }); } catch (x) { setErro(x.message); setOcupado(false); }
  }
  return (
    <Janela titulo={inicial.id ? 'Editar fabricante' : 'Novo fabricante'} aoFechar={aoFechar}>
      <form className="adm-form" onSubmit={salvar}>
        <Erro msg={erro} />
        <label>Nome do fabricante<input value={nome} onChange={e => setNome(e.target.value)} required maxLength={60} autoComplete="off" placeholder="Ex.: Genie" /></label>
        {inicial.id && inicial.treinamentos > 0 && <p className="dica">Usado em {inicial.treinamentos} treinamento(s). Mudar o nome também muda como ele aparece nesses treinamentos no painel.</p>}
        <label className="adm-check"><input type="checkbox" checked={ativo} onChange={e => setAtivo(e.target.checked)} /> Ativo (aparece no app do instrutor)</label>
        <div className="adm-botoes">
          <button type="submit" className="btn prim" disabled={ocupado}>{ocupado ? 'Salvando…' : 'Salvar'}</button>
          <button type="button" className="btn" onClick={aoFechar}>Cancelar</button>
        </div>
      </form>
    </Janela>
  );
}

function FormModelo({ inicial, fabricantes, aoSalvar, aoFechar }) {
  const [modelo, setModelo] = useState(inicial.modelo || '');
  const [fab, setFab] = useState(inicial.fabricante_id != null ? String(inicial.fabricante_id) : '');
  const [tipo, setTipo] = useState(inicial.tipo || '');
  const [ativo, setAtivo] = useState(inicial.ativo !== false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState('');
  async function salvar(e) {
    e.preventDefault();
    setOcupado(true); setErro('');
    try { await aoSalvar({ id: inicial.id, modelo, fabricante_id: fab ? Number(fab) : null, tipo: tipo || null, ativo }); } catch (x) { setErro(x.message); setOcupado(false); }
  }
  return (
    <Janela titulo={inicial.id ? 'Editar modelo' : 'Novo modelo'} aoFechar={aoFechar}>
      <form className="adm-form" onSubmit={salvar}>
        <Erro msg={erro} />
        <label>Fabricante
          <select value={fab} onChange={e => setFab(e.target.value)} required>
            <option value="">Escolha…</option>
            {fabricantes.map(f => <option key={f.id} value={f.id}>{f.nome}{f.ativo ? '' : ' (inativo)'}</option>)}
          </select>
        </label>
        <div className="dois empilha">
          <label>Modelo<input className="maiusc" value={modelo} onChange={e => setModelo(e.target.value.toUpperCase())} required maxLength={60} autoComplete="off" placeholder="Ex.: GS-1930" /></label>
          <label>Tipo (opcional)
            <select value={tipo} onChange={e => setTipo(e.target.value)}>
              <option value="">—</option>
              {[...new Set([...TIPOS, ...(tipo ? [tipo] : [])])].map(x => <option key={x} value={x}>{x}</option>)}
            </select>
          </label>
        </div>
        <label className="adm-check"><input type="checkbox" checked={ativo} onChange={e => setAtivo(e.target.checked)} /> Ativo (aparece no app do instrutor)</label>
        <div className="adm-botoes">
          <button type="submit" className="btn prim" disabled={ocupado}>{ocupado ? 'Salvando…' : 'Salvar'}</button>
          <button type="button" className="btn" onClick={aoFechar}>Cancelar</button>
        </div>
      </form>
    </Janela>
  );
}

export default function Maquinas({ api, avisar }) {
  const [dados, setDados] = useState(null); // { fabricantes, modelos }
  const [erro, setErro] = useState('');
  const [busca, setBusca] = useState('');
  const [verInativos, setVerInativos] = useState(false);
  const [form, setForm] = useState(null); // { tipo: 'fabricante'|'modelo', inicial }
  const [ocupado, setOcupado] = useState('');

  const carregar = useCallback(async () => {
    try {
      setDados(await api.catalogo());
      setErro('');
    } catch (e) {
      setErro(faltaSql(e) ? FALTA_SQL12 : e.message);
    }
  }, [api]);
  useEffect(() => { carregar(); }, [carregar]);

  const grupos = useMemo(() => {
    if (!dados) return [];
    const q = nk(busca);
    const casa = s => !q || nk(s).includes(q);
    const lista = dados.fabricantes.map(f => ({ fab: f, modelos: dados.modelos.filter(m => m.fabricante_id === f.id) }));
    const sem = dados.modelos.filter(m => m.fabricante_id == null || !dados.fabricantes.some(f => f.id === m.fabricante_id));
    if (sem.length) lista.push({ fab: { id: SEM, nome: 'Sem fabricante definido', ativo: true, sem: true }, modelos: sem });
    return lista
      .map(g => ({ ...g, modelos: g.modelos.filter(m => (verInativos || m.ativo) && (casa(m.modelo) || casa(g.fab.nome) || casa(m.tipo))) }))
      .filter(g => (verInativos || g.fab.ativo) && (casa(g.fab.nome) || g.modelos.length));
  }, [dados, busca, verInativos]);

  async function salvar(tipo, p) {
    if (tipo === 'fabricante') await api.salvarFabricante(p); else await api.salvarModelo(p);
    setForm(null);
    avisar(`${tipo === 'fabricante' ? 'Fabricante' : 'Modelo'} salvo. O app do instrutor recebe a lista atualizada na próxima vez que abrir com internet.`, 'ok');
    carregar();
  }

  async function alternar(tipo, x) {
    setOcupado(`${tipo}:${x.id}`);
    try {
      if (tipo === 'fabricante') await api.salvarFabricante({ id: x.id, nome: x.nome, ativo: !x.ativo });
      else await api.salvarModelo({ id: x.id, modelo: x.modelo, fabricante_id: x.fabricante_id, tipo: x.tipo, ativo: !x.ativo });
      avisar(`${tipo === 'fabricante' ? x.nome : x.modelo} ${x.ativo ? 'desativado' : 'reativado'}.`, 'ok');
      carregar();
    } catch (e) {
      avisar('Não foi possível alterar: ' + e.message, 'err');
    } finally {
      setOcupado('');
    }
  }

  async function excluir(tipo, x) {
    const nome = tipo === 'fabricante' ? x.nome : x.modelo;
    if (!confirm(`Excluir ${nome}? Isso não pode ser desfeito.${tipo === 'fabricante' ? ' Os modelos dele ficam "sem fabricante".' : ''}`)) return;
    setOcupado(`${tipo}:${x.id}`);
    try {
      await api.excluirCatalogo(tipo, x.id);
      avisar(`${nome} excluído.`, 'ok');
      carregar();
    } catch (e) {
      avisar('Não foi possível excluir: ' + e.message, 'err');
    } finally {
      setOcupado('');
    }
  }

  const nAtivos = dados ? dados.modelos.filter(m => m.ativo).length : 0;

  return (
    <section className="adm-pagina">
      <div className="adm-topo">
        <div>
          <h1>Máquinas</h1>
          <p className="adm-sub">Fabricantes e modelos que aparecem no app do instrutor{dados ? ` · ${dados.fabricantes.filter(f => f.ativo).length} fabricante(s) e ${nAtivos} modelo(s) ativos` : ''}.</p>
        </div>
        <div className="adm-botoes">
          <button type="button" className="btn" disabled={!dados} onClick={() => setForm({ tipo: 'fabricante', inicial: {} })}>Novo fabricante</button>
          <button type="button" className="btn prim" disabled={!dados || !dados.fabricantes.length} onClick={() => setForm({ tipo: 'modelo', inicial: {} })}>Novo modelo</button>
        </div>
      </div>

      <Erro msg={erro} />

      {dados && (
        <form className="adm-busca" onSubmit={e => e.preventDefault()}>
          <label className="adm-busca-texto">Buscar<input type="search" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Fabricante, modelo ou tipo" /></label>
          <label className="adm-check" style={{ minWidth: 0 }}><input type="checkbox" checked={verInativos} onChange={e => setVerInativos(e.target.checked)} /> Mostrar inativos</label>
        </form>
      )}

      {dados && !grupos.length && <div className="adm-vazio">{busca ? 'Nada encontrado.' : 'Nenhum fabricante cadastrado. Comece por "Novo fabricante".'}</div>}

      {grupos.map(({ fab, modelos }) => (
        <div key={fab.id} className={`adm-cat${fab.ativo ? '' : ' inativo'}`}>
          <div className="adm-cat-cab">
            <div>
              <h2>{fab.nome}{!fab.ativo && <small className="situ esp"> · inativo</small>}</h2>
              {fab.sem
                ? <p className="adm-sub">Modelos digitados em campo ou cadastrados antes. Edite para definir o fabricante.</p>
                : <p className="adm-sub">{modelos.length} modelo(s){fab.treinamentos ? ` · usado em ${fab.treinamentos} treinamento(s)` : ''}</p>}
            </div>
            {!fab.sem && (
              <div className="adm-botoes">
                <button type="button" className="btn peq" onClick={() => setForm({ tipo: 'modelo', inicial: { fabricante_id: fab.id } })}>Adicionar modelo</button>
                <button type="button" className="btn peq" onClick={() => setForm({ tipo: 'fabricante', inicial: fab })}>Editar</button>
                <button type="button" className={`btn peq${fab.ativo ? ' perigo-leve' : ''}`} disabled={ocupado === `fabricante:${fab.id}`} onClick={() => alternar('fabricante', fab)}>{fab.ativo ? 'Desativar' : 'Reativar'}</button>
                {!fab.treinamentos && <button type="button" className="link perigo" disabled={ocupado === `fabricante:${fab.id}`} onClick={() => excluir('fabricante', fab)}>Excluir</button>}
              </div>
            )}
          </div>
          {modelos.length > 0 && (
            <div className="adm-tabela-rolagem">
              <table className="adm-tabela cartoes">
                <thead><tr><th>Modelo</th><th>Tipo</th><th className="num">Treinamentos</th><th>Situação</th><th><span className="sr">Ações</span></th></tr></thead>
                <tbody>
                  {modelos.map(m => (
                    <tr key={m.id} className={m.ativo ? '' : 'inativo'}>
                      <td className="titulo" data-rotulo="Modelo"><b>{m.modelo}</b></td>
                      <td data-rotulo="Tipo">{m.tipo || '—'}</td>
                      <td className="num" data-rotulo="Treinamentos">{m.treinamentos}</td>
                      <td data-rotulo="Situação">{m.ativo ? <span className="situ ok">Ativo</span> : <span className="situ esp">Inativo</span>}</td>
                      <td className="adm-acoes">
                        <button type="button" className="btn peq" onClick={() => setForm({ tipo: 'modelo', inicial: m })}>{fab.sem ? 'Definir fabricante' : 'Editar'}</button>
                        <button type="button" className={`btn peq${m.ativo ? ' perigo-leve' : ''}`} disabled={ocupado === `modelo:${m.id}`} onClick={() => alternar('modelo', m)}>{m.ativo ? 'Desativar' : 'Reativar'}</button>
                        {!m.treinamentos && <button type="button" className="link perigo" disabled={ocupado === `modelo:${m.id}`} onClick={() => excluir('modelo', m)}>Excluir</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ))}

      {form && form.tipo === 'fabricante' && <FormFabricante inicial={form.inicial} aoSalvar={p => salvar('fabricante', p)} aoFechar={() => setForm(null)} />}
      {form && form.tipo === 'modelo' && <FormModelo inicial={form.inicial} fabricantes={dados ? dados.fabricantes : []} aoSalvar={p => salvar('modelo', p)} aoFechar={() => setForm(null)} />}
    </section>
  );
}
