import { useState } from 'react';
import { supabase } from '../supabase';
import Cabecalho, { LOGO_URL } from '../componentes/Cabecalho';
import Icone from '../componentes/Icone';
import CampoSenha from '../componentes/CampoSenha';

export default function Login({ online }) {
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(false);
  const [esqueci, setEsqueci] = useState(false);

  async function entrar(e) {
    e.preventDefault();
    setErro('');
    if (!online) { setErro('Sem internet. Para entrar é preciso estar conectado.'); return; }
    setCarregando(true);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password: senha });
    setCarregando(false);
    if (error) {
      setErro(/invalid login credentials/i.test(error.message) ? 'E-mail ou senha incorretos.'
        : /fetch|network/i.test(error.message) ? 'Sem conexão com o servidor. Tente de novo.'
        : 'Não foi possível entrar: ' + error.message);
    }
  }

  return (
    <div className="login-tela">
      <Cabecalho titulo="Treinamento PEMT" />
      <div className="login">
        <div className="login-marca">
          <img src={LOGO_URL} alt="Kimtech" className="login-logo" />
        </div>
        <form className="login-card" onSubmit={entrar}>
          <h1>Entrar</h1>
          <p className="dica">Use o e-mail e a senha de instrutor fornecidos pela Kimtech.</p>
          {erro && <div className="aviso" role="alert">{erro}</div>}
          <label>E-mail<input type="email" autoComplete="username" inputMode="email" value={email} onChange={e => setEmail(e.target.value)} required /></label>
          <CampoSenha id="login-senha" value={senha} onChange={e => setSenha(e.target.value)} />
          <button className="btn prim larg" type="submit" disabled={carregando}>{carregando ? 'Entrando…' : 'Entrar'}</button>
          <button type="button" className="link escuro esqueci" aria-expanded={esqueci} onClick={() => setEsqueci(v => !v)}>Esqueci a senha</button>
          {esqueci && (
            <div className="aviso atencao" role="note">
              <p>Peça ao administrador da Kimtech uma <b>senha provisória</b>. Ela é gerada no painel e, no primeiro acesso, você cria a sua.</p>
            </div>
          )}
          <p className="login-nota"><Icone nome="nuvem-ok" tamanho="16" />Seus treinamentos em andamento acompanham o seu login em qualquer aparelho.</p>
        </form>
      </div>
    </div>
  );
}

// Primeiro acesso com senha provisória (gerada pelo admin no painel): o instrutor cria a senha dele.
export function TrocarSenha({ nome, aoSair }) {
  const [nova, setNova] = useState('');
  const [repete, setRepete] = useState('');
  const [erro, setErro] = useState('');
  const [ocupado, setOcupado] = useState(false);

  async function salvar(e) {
    e.preventDefault();
    setErro('');
    if (nova.length < 8) { setErro('Use pelo menos 8 caracteres.'); return; }
    if (/^\d+$/.test(nova)) { setErro('Misture letras e números (só números é fácil de adivinhar).'); return; }
    if (nova !== repete) { setErro('As duas senhas não são iguais.'); return; }
    setOcupado(true);
    const { error } = await supabase.auth.updateUser({ password: nova, data: { trocar_senha: false } });
    setOcupado(false);
    if (error) {
      setErro(/same/i.test(error.message) ? 'A nova senha precisa ser diferente da provisória.'
        : /weak|short|characters/i.test(error.message) ? 'Senha fraca. Use pelo menos 8 caracteres, com letras e números.'
        : /fetch|network/i.test(error.message) ? 'Sem conexão. Tente de novo.'
        : 'Não foi possível salvar: ' + error.message);
    }
    // Deu certo: o login é atualizado e o app segue para a tela inicial sozinho
  }

  return (
    <div className="login-tela">
      <Cabecalho titulo="Treinamento PEMT" />
      <div className="login">
        <div className="login-marca"><img src={LOGO_URL} alt="Kimtech" className="login-logo" /></div>
        <form className="login-card" onSubmit={salvar}>
          <h1>Crie a sua senha</h1>
          <p className="dica">{nome ? `Olá, ${nome}. ` : ''}Você entrou com uma senha provisória. Crie agora a senha que vai usar daqui para frente.</p>
          {erro && <div className="aviso" role="alert">{erro}</div>}
          <CampoSenha id="nova-senha" rotulo="Nova senha" autoComplete="new-password" value={nova} onChange={e => setNova(e.target.value)} />
          <CampoSenha id="repete-senha" rotulo="Repita a nova senha" autoComplete="new-password" value={repete} onChange={e => setRepete(e.target.value)} />
          <button className="btn prim larg" type="submit" disabled={ocupado}>{ocupado ? 'Salvando…' : 'Salvar e continuar'}</button>
          <button type="button" className="link escuro esqueci" onClick={aoSair}>Sair</button>
        </form>
      </div>
    </div>
  );
}
