import React, { useId } from 'react';

// Mascote da Tô Coxinha desenhado em SVG, uma expressão por etapa do pedido.
// estado: recebido | confirmado | preparando | pronto | entregue | cancelado | aviso
// Aproximação feita a partir da logomarca: quando houver a arte original, é só trocar este arquivo.
const TRACO = '#6b3410';
const OLHO = '#2b1608';
const BOCA = '#7a2a1a';
const BRACO = '#e8921f';
const MAO = '#f5a623';

function OlhoAberto({ cx }) {
  return (
    <>
      <ellipse cx={cx} cy="76" rx="7" ry="9" fill="#fff" stroke={TRACO} strokeWidth="2" />
      <circle cx={cx + 1} cy="78" r="4.4" fill={OLHO} />
      <circle cx={cx + 2.4} cy="76" r="1.5" fill="#fff" />
    </>
  );
}

function Boca({ cheia }) {
  return (
    <>
      <path d={`M48 90 Q60 ${cheia ? 108 : 104} 72 90 Z`} fill={BOCA} stroke={TRACO} strokeWidth="2" strokeLinejoin="round" />
      <path d="M53 97 Q60 103 67 97 Q60 93 53 97Z" fill="#ef7b6b" />
    </>
  );
}

const ROSTOS = {
  recebido: (
    <>
      <OlhoAberto cx={47} /><OlhoAberto cx={73} /><Boca />
    </>
  ),
  confirmado: (
    <>
      <OlhoAberto cx={47} /><OlhoAberto cx={73} /><Boca cheia />
    </>
  ),
  preparando: (
    <>
      <ellipse cx="47" cy="78" rx="7" ry="8" fill="#fff" stroke={TRACO} strokeWidth="2" />
      <ellipse cx="73" cy="78" rx="7" ry="8" fill="#fff" stroke={TRACO} strokeWidth="2" />
      <circle cx="48" cy="80" r="4.2" fill={OLHO} /><circle cx="74" cy="80" r="4.2" fill={OLHO} />
      <path d="M38 69 L56 74 M82 69 L64 74" stroke={TRACO} strokeWidth="3.4" strokeLinecap="round" fill="none" />
      <path d="M52 94 Q56 91 60 94 Q64 97 68 94" fill="none" stroke={BOCA} strokeWidth="3" strokeLinecap="round" />
      <path d="M96 56 q5 7 0 11 q-5 -4 0 -11z" fill="#6ec3f0" />
    </>
  ),
  pronto: (
    <>
      <OlhoAberto cx={47} />
      <path d="M66 78 Q73 70 80 78" fill="none" stroke={TRACO} strokeWidth="3.4" strokeLinecap="round" />
      <Boca />
    </>
  ),
  cancelado: (
    <>
      <OlhoAberto cx={47} /><OlhoAberto cx={73} />
      <path d="M38 70 L55 63 M82 70 L65 63" stroke={TRACO} strokeWidth="3.2" strokeLinecap="round" fill="none" />
      <path d="M50 98 Q60 88 70 98" fill="none" stroke={BOCA} strokeWidth="3.2" strokeLinecap="round" />
      <path d="M38 88 q5 8 0 12 q-5 -4 0 -12z" fill="#6ec3f0" />
    </>
  ),
  entregue: (
    <>
      <path d="M39 80 Q47 70 55 80 M65 80 Q73 70 81 80" fill="none" stroke={TRACO} strokeWidth="3.6" strokeLinecap="round" />
      <Boca cheia />
    </>
  ),
  aviso: (
    <>
      <OlhoAberto cx={47} /><OlhoAberto cx={73} />
      <path d="M38 69 L55 72 M82 69 L65 72" stroke={TRACO} strokeWidth="3" strokeLinecap="round" fill="none" />
      <Boca />
    </>
  ),
};

const PROPS = {
  recebido: (
    <>
      <path d="M92 96 L100 92" stroke={BRACO} strokeWidth="5.5" strokeLinecap="round" />
      <g transform="rotate(8 104 84)">
        <rect x="94" y="62" width="22" height="30" rx="3" fill="#fff" stroke="#c9bdb2" strokeWidth="1.5" />
        <path d="M98 70 h14 M98 76 h14 M98 82 h9" stroke="#b81d24" strokeWidth="2" strokeLinecap="round" />
      </g>
      <circle cx="100" cy="93" r="5.8" fill={MAO} stroke={TRACO} strokeWidth="1.6" />
    </>
  ),
  confirmado: (
    <>
      <path d="M92 92 L101 82" stroke={BRACO} strokeWidth="5.5" strokeLinecap="round" />
      <circle cx="103" cy="78" r="6.5" fill={MAO} stroke={TRACO} strokeWidth="1.6" />
      <circle cx="99" cy="72" r="3.2" fill="none" stroke={TRACO} strokeWidth="1.8" />
      <path d="M105 70 l2 -8 M109 73 l4 -7 M110 78 l5 -4" stroke={MAO} strokeWidth="3.2" strokeLinecap="round" />
      <circle cx="108" cy="46" r="11" fill="#16a34a" stroke="#fff" strokeWidth="2.4" />
      <path d="M102.5 46.5 l4 4 l7 -8" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  preparando: (
    <>
      <path d="M92 100 L102 94" stroke={BRACO} strokeWidth="5.5" strokeLinecap="round" />
      <path d="M103 94 L112 68" stroke="#8a8f98" strokeWidth="3.5" strokeLinecap="round" />
      <ellipse cx="114" cy="62" rx="8" ry="6" fill="#aeb4bd" stroke="#6f747c" strokeWidth="1.2" transform="rotate(-20 114 62)" />
      <circle cx="102" cy="95" r="5.8" fill={MAO} stroke={TRACO} strokeWidth="1.6" />
      <path d="M12 40 q-5 -7 0 -13 q5 -6 0 -12 M24 42 q-5 -7 0 -13 q5 -6 0 -12" fill="none" stroke="#c9bdb2" strokeWidth="2.6" strokeLinecap="round" />
    </>
  ),
  pronto: (
    <>
      <path d="M92 100 L98 92" stroke={BRACO} strokeWidth="5.5" strokeLinecap="round" />
      <path d="M96 92 q3 -12 9 0" fill="none" stroke="#8a5a2b" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M88 94 h24 l-3 26 h-18z" fill="#d9a15e" stroke="#a8742f" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M92 102 h16" stroke="#b81d24" strokeWidth="3" strokeLinecap="round" />
      <circle cx="98" cy="93" r="5.8" fill={MAO} stroke={TRACO} strokeWidth="1.6" />
    </>
  ),
  cancelado: (
    <>
      <path d="M92 98 L98 104" stroke={BRACO} strokeWidth="5.5" strokeLinecap="round" />
      <circle cx="99" cy="105" r="5.2" fill={MAO} stroke={TRACO} strokeWidth="1.6" />
    </>
  ),
  aviso: (
    <>
      <path d="M92 92 L101 82" stroke={BRACO} strokeWidth="5.5" strokeLinecap="round" />
      <circle cx="103" cy="78" r="6.5" fill={MAO} stroke={TRACO} strokeWidth="1.6" />
      <circle cx="99" cy="72" r="3.2" fill="none" stroke={TRACO} strokeWidth="1.8" />
      <path d="M105 70 l2 -8 M109 73 l4 -7 M110 78 l5 -4" stroke={MAO} strokeWidth="3.2" strokeLinecap="round" />
      <circle cx="108" cy="46" r="11" fill="#f59e0b" stroke="#fff" strokeWidth="2.4" />
      <path d="M108 40 v8" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      <circle cx="108" cy="52" r="1.8" fill="#fff" />
    </>
  ),
  entregue: (
    <>
      <path d="M92 98 L100 92" stroke={BRACO} strokeWidth="5.5" strokeLinecap="round" />
      <rect x="94" y="84" width="14" height="14" rx="6" fill={MAO} stroke={TRACO} strokeWidth="1.6" />
      <rect x="97" y="70" width="7" height="17" rx="3.5" fill={MAO} stroke={TRACO} strokeWidth="1.6" />
      <path
        d="M14 46 l2 6 6 2 -6 2 -2 6 -2 -6 -6 -2 6 -2z M106 34 l1.6 4.6 4.6 1.6 -4.6 1.6 -1.6 4.6 -1.6 -4.6 -4.6 -1.6 4.6 -1.6z"
        fill="#f5b72e"
      />
    </>
  ),
};

export default function MascoteCoxinha({ estado = 'recebido', className = '', style }) {
  const gradId = useId().replace(/:/g, '');
  const cozinhando = estado === 'preparando';
  return (
    <svg viewBox="0 0 120 134" role="img" aria-label={`Mascote da Tô Coxinha: ${estado}`} className={className} style={style} xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffc83d" />
          <stop offset="1" stopColor="#f29a1f" />
        </linearGradient>
      </defs>
      <ellipse cx="45" cy="127" rx="12" ry="5.5" fill="#f28a1a" stroke={TRACO} strokeWidth="1.8" />
      <ellipse cx="75" cy="127" rx="12" ry="5.5" fill="#f28a1a" stroke={TRACO} strokeWidth="1.8" />
      <path d="M28 98 L22 104" stroke={BRACO} strokeWidth="5.5" strokeLinecap="round" />
      <circle cx="21" cy="105" r="5.2" fill={MAO} stroke={TRACO} strokeWidth="1.6" />
      <path
        d="M60 30 C68 30 74 42 84 60 C98 82 104 98 96 110 C90 120 74 124 60 124 C46 124 30 120 24 110 C16 98 22 82 36 60 C46 42 52 30 60 30Z"
        fill={`url(#${gradId})`} stroke={TRACO} strokeWidth="2.4" strokeLinejoin="round"
      />
      <path d="M32 98 C28 90 28 80 34 70" fill="none" stroke="#fff" strokeOpacity=".4" strokeWidth="4.5" strokeLinecap="round" />
      <ellipse cx="36" cy="92" rx="6" ry="3.6" fill="#ef6b5b" opacity=".55" />
      <ellipse cx="84" cy="92" rx="6" ry="3.6" fill="#ef6b5b" opacity=".55" />
      {ROSTOS[estado]}
      {PROPS[estado]}
      {cozinhando ? (
        <>
          <path d="M36 32 C26 32 22 15 37 13 C39 3 55 0 60 8 C66 0 82 3 83 13 C98 15 94 32 84 32Z" fill="#fff" stroke="#d9cfc4" strokeWidth="1.6" />
          <rect x="37" y="29" width="46" height="9" rx="3" fill="#fff" stroke="#d9cfc4" strokeWidth="1.6" />
        </>
      ) : (
        <>
          <path d="M36 44 C34 22 84 18 86 44 Z" fill="#d8262c" stroke={TRACO} strokeWidth="2.2" strokeLinejoin="round" />
          <path d="M24 46 C28 38 60 36 88 46 C74 54 40 54 24 46Z" fill="#b81d24" stroke={TRACO} strokeWidth="2.2" strokeLinejoin="round" />
          <circle cx="62" cy="22" r="3.4" fill="#b81d24" stroke={TRACO} strokeWidth="1.6" />
          <circle cx="62" cy="34" r="4.4" fill="#fff" />
          <path d="M60 34 h4 M62 32 v4" stroke="#b81d24" strokeWidth="1.4" />
        </>
      )}
    </svg>
  );
}
