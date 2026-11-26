// Escolha quando o mesmo treinamento mudou em dois aparelhos (ou foi descartado em outro).
// Nada é decidido sozinho: o instrutor escolhe qual versão vale.
import { useState } from 'react';
import Icone from './Icone';

const quando = em => (em ? new Date(em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

export default function AvisoConflito({ conflito, aoResolver }) {
  const [ocupado, setOcupado] = useState('');
  const [erro, setErro] = useState('');
  if (!conflito) return null;
  const removido = !!conflito.removido;

  async function escolher(escolha) {
    setOcupado(escolha); setErro('');
    try { await aoResolver(escolha); } catch (e) { setErro(e.message || 'Não foi possível agora. Confira a internet e tente de novo.'); }
    finally { setOcupado(''); }
  }

  return (
    <div className="conflito" role="alert">
      <div className="conflito-topo">
        <span className="conflito-ic"><Icone nome="alerta" /></span>
        <div>
          <b>{removido ? 'Descartado em outro aparelho' : 'Alterado em outro aparelho'}</b>
          <p>{removido
            ? 'Este treinamento foi descartado em outro aparelho com o seu login. Escolha o que fazer com a cópia deste aparelho.'
            : <>A versão da nuvem foi salva{conflito.aparelho ? <> em <b>{conflito.aparelho}</b></> : ''}{conflito.em ? ` (${quando(conflito.em)})` : ''}, e este aparelho também tem alterações. Escolha qual versão vale.</>}</p>
        </div>
      </div>
      {erro && <p className="erro-campo">{erro}</p>}
      <div className="conflito-bts">
        <button type="button" className="btn peq prim" disabled={!!ocupado} onClick={() => escolher('aparelho')}>
          {ocupado === 'aparelho' ? 'Salvando…' : removido ? 'Manter neste aparelho' : 'Manter a deste aparelho'}
        </button>
        <button type="button" className="btn peq" disabled={!!ocupado} onClick={() => escolher('nuvem')}>
          {ocupado === 'nuvem' ? 'Aguarde…' : removido ? 'Descartar também' : 'Usar a da nuvem'}
        </button>
      </div>
    </div>
  );
}
