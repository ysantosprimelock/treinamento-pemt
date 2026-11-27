// Instrutores e administradores: cadastro, senha provisória, ativar/desativar e avisos no celular.
// Sem e-mail: os logins (@kimtechmanutencao.com.br) não têm caixa de entrada. O admin gera a senha
// provisória aqui e repassa ao instrutor (ex.: WhatsApp); no 1º acesso o app obriga a criar a senha dele.
import { useState } from 'react';
import { fmtData, fmtDataHoraIso } from './comum.jsx';
import { urlApp } from './Agenda.jsx';

const DOMINIO = '@kimtechmanutencao.com.br';

function SenhaGerada({ dados, aoFechar }) {
  const [copiado, setCopiado] = useState(false);
  const texto = `Acesso ao app de treinamentos Kimtech\nEndereço: ${urlApp()}\nLogin: ${dados.login}\nSenha provisória: ${dados.senha}\nNo primeiro acesso, o app pede para você criar a sua senha.`;
  async function copiar() {
    try { await navigator.clipboard.writeText(texto); setCopiado(true); } catch { setCopiado(false); }
  }
  return (
    <div className="aviso bom senha-gerada" role="status">
      <b>{dados.titulo}</b>
      <dl className="resumo" style={{ margin: '8px 0' }}>
        <dt>Login</dt><dd><code>{dados.login}</code></dd>
        <dt>Senha provisória</dt><dd><code className="senha-provisoria">{dados.senha}</code></dd>
      </dl>
      <p>Ela aparece <b>só agora</b>. Copie e envie ao instrutor. No primeiro acesso ele cria a senha dele.</p>
      <div className="adm-botoes" style={{ marginTop: 10 }}>
        <button type="button" className="btn peq prim" onClick={copiar}>{copiado ? 'Copiado ✓' : 'Copiar mensagem para o instrutor'}</button>
        <button type="button" className="btn peq" onClick={aoFechar}>Fechar</button>
      </div>
    </div>
  );
}

export default function Instrutores({ api, instrutores, recarregar, avisar }) {
  const [ocupado, setOcupado] = useState('');
  const [form, setForm] = useState(null); // null = fechado; { nome, usuario }
  const [gerada, setGerada] = useState(null);

  async function teste(i) {
    setOcupado(i.id);
    try {
      const r = await api.avisar({ usuarios: [i.id], titulo: 'Aviso de teste', corpo: 'Os avisos do app de treinamento estão funcionando neste celular.', url: urlApp(), tag: 'teste' });
      if (!r.aparelhos) avisar(`${i.nome} não tem celular com avisos ativos. Peça para abrir o app e tocar em "Ativar avisos".`, 'atencao');
      else avisar(`Aviso de teste enviado para ${r.enviados} de ${r.aparelhos} celular(es) de ${i.nome}.${r.removidos ? ` ${r.removidos} inscrição(ões) vencida(s) removida(s).` : ''}`, r.enviados ? 'ok' : 'atencao');
      recarregar();
    } catch (e) {
      avisar('O aviso não foi enviado: ' + e.message, 'err');
    } finally {
      setOcupado('');
    }
  }

  async function criar(e) {
    e.preventDefault();
    const usuario = form.usuario.trim().toLowerCase();
    const login = usuario.includes('@') ? usuario : usuario + DOMINIO;
    setOcupado('novo');
    try {
      const r = await api.instrutor({ acao: 'criar', nome: form.nome, login });
      setGerada({ titulo: `Instrutor ${form.nome.trim().toUpperCase()} criado`, login: r.login, senha: r.senha });
      setForm(null);
      recarregar();
    } catch (err) {
      avisar('Não foi possível criar o instrutor: ' + err.message, 'err');
    } finally {
      setOcupado('');
    }
  }

  async function novaSenha(i) {
    if (!confirm(`Gerar uma senha provisória nova para ${i.nome}? A senha atual dele deixa de funcionar.`)) return;
    setOcupado(i.id);
    try {
      const r = await api.instrutor({ acao: 'senha', usuario_id: i.id });
      setGerada({ titulo: `Nova senha provisória de ${i.nome}`, login: i.email, senha: r.senha });
    } catch (err) {
      avisar('Não foi possível gerar a senha: ' + err.message, 'err');
    } finally {
      setOcupado('');
    }
  }

  async function alternarAtivo(i) {
    const desativar = i.ativo;
    if (!confirm(desativar
      ? `Desativar ${i.nome}? Ele não consegue mais entrar no app. Os treinamentos dele continuam registrados.`
      : `Reativar ${i.nome}? Ele volta a entrar com a senha que já tinha.`)) return;
    setOcupado(i.id);
    try {
      await api.instrutor({ acao: 'ativo', usuario_id: i.id, ativo: !desativar });
      avisar(`${i.nome} ${desativar ? 'desativado' : 'reativado'}.`, 'ok');
      recarregar();
    } catch (err) {
      avisar('Não foi possível alterar o acesso: ' + err.message, 'err');
    } finally {
      setOcupado('');
    }
  }

  return (
    <section className="adm-pagina">
      <div className="adm-topo">
        <h1>Instrutores</h1>
        <div className="adm-botoes">
          <button type="button" className="btn prim" onClick={() => { setGerada(null); setForm({ nome: '', usuario: '' }); }} disabled={!!form}>Novo instrutor</button>
        </div>
      </div>

      {gerada && <SenhaGerada dados={gerada} aoFechar={() => setGerada(null)} />}

      {form && (
        <form className="sec adm-form-instrutor" onSubmit={criar}>
          <h2 style={{ marginTop: 0 }}>Novo instrutor</h2>
          <div className="dois empilha">
            <label>Nome completo<input value={form.nome} onChange={e => setForm(f => ({ ...f, nome: e.target.value }))} required minLength={2} autoComplete="off" /></label>
            <label>Login
              <div className="login-dominio">
                <input value={form.usuario} onChange={e => setForm(f => ({ ...f, usuario: e.target.value.replace(/\s/g, '') }))} required placeholder="nome.sobrenome" autoComplete="off" autoCapitalize="off" spellCheck={false} />
                {!form.usuario.includes('@') && <span>{DOMINIO}</span>}
              </div>
            </label>
          </div>
          <p className="dica">O login não precisa ser um e-mail que exista. A senha provisória é gerada na hora e aparece uma única vez.</p>
          <div className="adm-botoes">
            <button type="submit" className="btn prim" disabled={ocupado === 'novo'}>{ocupado === 'novo' ? 'Criando…' : 'Criar e gerar senha'}</button>
            <button type="button" className="btn" onClick={() => setForm(null)}>Cancelar</button>
          </div>
        </form>
      )}

      <div className="adm-tabela-rolagem">
        <table className="adm-tabela cartoes">
          <thead><tr><th>Nome</th><th>Login</th><th>Papel</th><th className="num">Treinamentos</th><th>Último treinamento</th><th className="num">Agendados</th><th>Avisos no celular</th><th>Último acesso</th><th><span className="sr">Ações</span></th></tr></thead>
          <tbody>
            {instrutores.map(i => (
              <tr key={i.id} className={i.ativo ? '' : 'inativo'}>
                <td className="titulo" data-rotulo="Nome"><b>{i.nome}</b>{!i.ativo && <small>inativo</small>}</td>
                <td data-rotulo="Login">{i.email || '—'}</td>
                <td data-rotulo="Papel">{i.papel === 'admin' ? 'Administrador' : 'Instrutor'}</td>
                <td className="num" data-rotulo="Treinamentos">{i.treinamentos}</td>
                <td className="nowrap" data-rotulo="Último treinamento">{i.ultimo_treinamento ? fmtData(i.ultimo_treinamento) : '—'}</td>
                <td className="num" data-rotulo="Agendados">{i.agendados}</td>
                <td data-rotulo="Avisos no celular">{i.aparelhos_aviso ? <span className="situ ok">{i.aparelhos_aviso} celular{i.aparelhos_aviso > 1 ? 'es' : ''}</span> : <span className="situ esp">não ativou</span>}</td>
                <td className="nowrap" data-rotulo="Último acesso"><small>{i.ultimo_acesso ? fmtDataHoraIso(i.ultimo_acesso) : '—'}</small></td>
                <td className="adm-acoes-instrutor">
                  <div className="adm-acoes-coluna">
                    <button type="button" className="btn peq" disabled={!i.ativo || !i.aparelhos_aviso || ocupado === i.id} onClick={() => teste(i)}>Aviso de teste</button>
                    {i.papel !== 'admin' && <button type="button" className="btn peq" disabled={!i.ativo || ocupado === i.id} onClick={() => novaSenha(i)}>Nova senha</button>}
                    {i.papel !== 'admin' && <button type="button" className={`btn peq${i.ativo ? ' perigo-leve' : ''}`} disabled={ocupado === i.id} onClick={() => alternarAtivo(i)}>{i.ativo ? 'Desativar' : 'Reativar'}</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
