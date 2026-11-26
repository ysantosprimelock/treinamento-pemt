// Indicador de onde o treinamento está salvo (cápsula de vidro no cabeçalho e nos cartões).
// estado: { fase: 'nuvem' | 'sincronizando' | 'pendente' | 'conflito' | 'local', salvoEm, aparelho, conflito }
import Icone from './Icone';

const hora = ms => (ms ? new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '');

export function textoNuvem(estado, online = true) {
  const fase = estado ? estado.fase : 'local';
  if (fase === 'conflito') return { ic: 'alerta', cls: 'err', txt: 'Versões diferentes', longo: 'Alterado em outro aparelho' };
  if (fase === 'sincronizando') return { ic: 'sincronizar', cls: 'gira', txt: 'Sincronizando…', longo: 'Sincronizando com a nuvem…' };
  if (!online) return { ic: 'nuvem-off', cls: 'esp', txt: 'Salvo no aparelho', longo: 'Sem internet · salvo neste aparelho' };
  if (fase === 'pendente') return { ic: 'nuvem', cls: 'esp', txt: 'Salvando…', longo: 'Salvando na nuvem…' };
  if (fase === 'nuvem') return { ic: 'nuvem-ok', cls: 'ok', txt: `Na nuvem · ${hora(estado.salvoEm)}`, longo: `Salvo na nuvem às ${hora(estado.salvoEm)}` };
  return { ic: 'aparelho', cls: '', txt: 'Salvo no aparelho', longo: 'Salvo neste aparelho' };
}

export default function StatusNuvem({ estado, online = true, compacto = false }) {
  const s = textoNuvem(estado, online);
  return (
    <span className={`nuvem-pill ${s.cls}${compacto ? ' compacto' : ''}`} role="status" aria-live="polite" title={s.longo}>
      <Icone nome={s.ic} tamanho="1.05em" />
      <span>{compacto ? s.txt : s.longo}</span>
    </span>
  );
}
