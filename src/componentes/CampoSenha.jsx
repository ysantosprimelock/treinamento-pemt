// Campo de senha com botão para mostrar/ocultar (funciona no celular e no computador).
// O botão é um <button type="button">: não envia o formulário. Ao enviar, a senha volta a ficar oculta.
import { useState } from 'react';
import Icone from './Icone';

export default function CampoSenha({ id = 'campo-senha', rotulo = 'Senha', value, onChange, autoComplete = 'current-password' }) {
  const [ver, setVer] = useState(false);
  return (
    <>
      <label htmlFor={id} className="senha-rotulo">{rotulo}</label>
      <div className="senha-campo">
        <input id={id} type={ver ? 'text' : 'password'} autoComplete={autoComplete} autoCapitalize="off" autoCorrect="off" spellCheck={false}
          value={value} onChange={onChange} required />
        <button type="button" className="senha-ver" onClick={() => setVer(v => !v)}
          aria-label={ver ? 'Ocultar senha' : 'Mostrar senha'} aria-pressed={ver} aria-controls={id} title={ver ? 'Ocultar senha' : 'Mostrar senha'}>
          <Icone nome={ver ? 'olho-off' : 'olho'} tamanho="22" />
        </button>
      </div>
    </>
  );
}
