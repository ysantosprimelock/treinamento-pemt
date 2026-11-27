// Página pública de verificação do certificado (aberta pelo QR code impresso no certificado).
// <endereço do app>?v=<código>. Sem login. Mostra só o necessário para conferir a autenticidade.
import { useEffect, useState } from 'react';
import { supabase, configurado } from '../supabase';
import Cabecalho, { LOGO_URL } from '../componentes/Cabecalho';
import Icone from '../componentes/Icone';
import { fmtData } from '../lib/util';

const SITUACAO = {
  valido: { cls: 'ok', ic: 'ok', titulo: 'Certificado válido', texto: 'Este certificado foi emitido pela Kimtech e está dentro da validade.' },
  vencido: { cls: 'esp', ic: 'relogio', titulo: 'Certificado vencido', texto: 'Este certificado foi emitido pela Kimtech, mas a validade terminou. É preciso fazer a reciclagem.' },
  nao_aprovado: { cls: 'err', ic: 'alerta', titulo: 'Sem certificado', texto: 'O operador participou do treinamento, mas não foi aprovado na avaliação. Não há certificado válido.' }
};

const limpar = s => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 12);
const comTracos = s => limpar(s).replace(/(.{4})(?=.)/g, '$1-');

export default function Verificar({ codigo: inicial = '', api = null }) {
  const [codigo, setCodigo] = useState(comTracos(inicial));
  const [res, setRes] = useState(null); // null | 'carregando' | { encontrado, ... } | { erro }

  async function consultar(c) {
    if (limpar(c).length !== 12) { setRes({ encontrado: false, incompleto: true }); return; }
    setRes('carregando');
    try {
      const chamar = api || (async cod => {
        const { data, error } = await supabase.rpc('certificado_verificar', { p_codigo: cod });
        if (error) throw error;
        return data;
      });
      setRes(await chamar(limpar(c)));
    } catch (e) {
      setRes({ erro: /fetch|network/i.test(e.message || '') ? 'Sem conexão. Confira a internet e tente de novo.' : 'Não foi possível consultar agora. Tente de novo em instantes.' });
    }
  }

  useEffect(() => { if (inicial && (api || configurado)) consultar(inicial); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const s = res && res.encontrado ? SITUACAO[res.situacao] || SITUACAO.valido : null;

  return (
    <div className="verificar">
      <Cabecalho titulo="Verificação de certificado" />
      <main>
        <div className="login-marca"><img src={LOGO_URL} alt="Kimtech" className="login-logo" /></div>

        {res === 'carregando' && <div className="centro">Consultando…</div>}

        {s && (
          <section className={`verif-card ${s.cls}`} aria-live="polite">
            <div className="verif-selo"><Icone nome={s.ic} tamanho="34" /></div>
            <h1>{s.titulo}</h1>
            <p className="verif-texto">{s.texto}</p>
            <dl className="resumo verif-dados">
              <dt>Operador</dt><dd>{res.nome}</dd>
              <dt>CPF</dt><dd>{res.cpf}</dd>
              <dt>Treinamento</dt><dd>{res.curso}</dd>
              <dt>Empresa</dt><dd>{res.cliente}</dd>
              <dt>Data e local</dt><dd>{fmtData(res.data)} · {res.local}</dd>
              {res.situacao !== 'nao_aprovado' && <><dt>Validade</dt><dd><b>até {fmtData(res.validade)}</b></dd></>}
              <dt>Instrutor</dt><dd>{res.instrutor}</dd>
              <dt>Código</dt><dd><code>{res.codigo}</code></dd>
            </dl>
            <p className="verif-dica">Confira se o nome e o CPF acima são os mesmos do certificado em mãos. Consulta feita em {new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}.</p>
          </section>
        )}

        {res && res !== 'carregando' && !res.encontrado && !res.erro && (
          <div className="aviso" role="alert">
            <b>{res.incompleto ? 'Código incompleto' : 'Certificado não encontrado'}</b>
            <p>{res.incompleto ? 'O código tem 12 letras e números (ex.: 3F9A-12BC-7E04).' : 'Confira o código impresso no certificado. Se estiver certo e não aparecer, o documento pode não ter sido emitido pela Kimtech.'}</p>
          </div>
        )}
        {res && res.erro && <div className="aviso" role="alert"><p>{res.erro}</p></div>}

        <form className="sec verif-form" onSubmit={e => { e.preventDefault(); consultar(codigo); }}>
          <label>Código do certificado
            <input value={codigo} onChange={e => setCodigo(comTracos(e.target.value))} placeholder="0000-0000-0000" inputMode="text"
              autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={14} />
          </label>
          <button type="submit" className="btn prim larg" disabled={res === 'carregando'}><Icone nome="escudo" />Verificar</button>
        </form>
        <p className="verif-rodape">Verificação oficial dos certificados de treinamento emitidos pela Kimtech.</p>
      </main>
    </div>
  );
}
