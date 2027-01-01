import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Crown } from 'lucide-react';
import { getAllPlugins } from '../core/villains/registry';
import { assetUrl } from '../lib/assets';
import { ACTION_IMG } from './shared/actionImages';
import { ModalStage } from './shared/ModalStage';
import { resetTips } from '../lib/firstTimeTips';

const PLUGINS = getAllPlugins();

/** Ficha de acción con su nombre debajo (misma imagen que en el tablero). */
function Token({ type, label }: { type: string; label: string }) {
  return (
    <div className="howto-token">
      <img src={ACTION_IMG[type]} alt="" />
      <span>{label}</span>
    </div>
  );
}

interface Slide { title: string; visual: ReactNode; text: ReactNode }

const SLIDES: Slide[] = [
  {
    title: 'Cada villano, su propia historia',
    visual: (
      <div className="howto-portraits">
        {PLUGINS.map(p => (
          <div key={p.id} className="howto-portrait" style={{ '--villain': p.color } as CSSProperties}>
            <img src={assetUrl(`villains/${p.id}.webp`)} alt="" />
            <span>{p.name}</span>
          </div>
        ))}
      </div>
    ),
    text: (
      <>
        <p>Cada jugador es un villano con un <strong>objetivo distinto</strong>: el primero que lo cumple gana.</p>
        <p>Maléfica y el Príncipe Juan ganan al <strong>empezar</strong> su turno con el objetivo cumplido; los demás, en cuanto lo consiguen.</p>
      </>
    ),
  },
  {
    title: 'Tu Reino',
    visual: (
      <div className="howto-kingdom">
        {[0, 1, 2, 3].map(i => (
          <div key={i} className={`howto-loc ${i === 1 ? 'has-pawn' : ''}`}>
            <div className="howto-loc-row"><i /><i /></div>
            {i === 1 && <Crown className="howto-loc-pawn" />}
            <div className="howto-loc-row"><i /><i /></div>
          </div>
        ))}
      </div>
    ),
    text: (
      <>
        <p>Tu tablero tiene <strong>4 ubicaciones</strong>. Cada una tiene unas <strong>casillas de acción</strong> (los círculos).</p>
        <p>La <strong>corona</strong> es tu peón: marca en qué ubicación estás. Debajo de cada ubicación irán tus Aliados y Objetos.</p>
      </>
    ),
  },
  {
    title: '1 · Mover',
    visual: (
      <div className="howto-kingdom">
        {[0, 1, 2, 3].map(i => (
          <div key={i} className={`howto-loc ${i === 2 ? 'is-target' : ''}`}>
            <div className="howto-loc-row"><i /><i /></div>
            {i === 1 && <Crown className="howto-loc-pawn is-leaving" />}
            {i === 2 && <Crown className="howto-loc-pawn is-arriving" />}
            <div className="howto-loc-row"><i /><i /></div>
          </div>
        ))}
      </div>
    ),
    text: (
      <>
        <p>Tu turno empieza <strong>moviendo el peón a otra ubicación</strong>: toca la ubicación a la que quieres ir.</p>
        <p>Tienes que moverte siempre; no puedes quedarte donde estabas (salvo que una carta diga lo contrario).</p>
      </>
    ),
  },
  {
    title: '2 · Acciones',
    visual: (
      <div className="howto-tokens">
        <Token type="GAIN_POWER" label="Ganar Poder" />
        <Token type="PLAY_CARD" label="Jugar carta" />
        <Token type="ACTIVATE_CARD" label="Activar" />
        <Token type="MOVE_ITEM_ALLY" label="Mover Obj./Aliado" />
        <Token type="MOVE_HERO" label="Mover Héroe" />
        <Token type="FATE" label="Destino" />
        <Token type="VANQUISH" label="Vencer" />
        <Token type="DISCARD" label="Descartar" />
      </div>
    ),
    text: (
      <>
        <p>En la ubicación donde estás puedes usar <strong>cada acción visible una vez</strong>, en el orden que quieras. Las que puedes usar <strong>brillan</strong>.</p>
        <p>Para jugar una carta, arrástrala de tu mano a una ubicación (en móvil, tócala y pulsa <strong>Jugar</strong>). Cuesta el <strong>Poder</strong> que pone en su esquina. Cuando termines, pulsa <strong>Fin acciones</strong>.</p>
      </>
    ),
  },
  {
    title: 'Destino y Héroes',
    visual: (
      <div className="howto-hero">
        <div className="howto-hero-card"><span>Héroe</span><b>4</b></div>
        <div className="howto-loc is-covered">
          <div className="howto-loc-row"><i className="is-blocked" /><i className="is-blocked" /></div>
          <div className="howto-loc-row"><i /><i /></div>
        </div>
      </div>
    ),
    text: (
      <>
        <p>Con la acción <strong>Destino</strong> robas 2 cartas del mazo de Destino de un rival, eliges una y se la pones en contra: casi siempre un <strong>Héroe</strong>.</p>
        <p>Un Héroe <strong>tapa las acciones de arriba</strong> de su ubicación. Quítalo con <strong>Vencer</strong>: usa Aliados de esa ubicación (o de una vecina) cuya Fuerza sume al menos la del Héroe.</p>
      </>
    ),
  },
  {
    title: '3 · Robar',
    visual: (
      <div className="howto-draw">
        {[0, 1, 2, 3].map(i => <div key={i} className="howto-card-back" style={{ '--i': i } as CSSProperties} />)}
      </div>
    ),
    text: (
      <>
        <p>Al final del turno pulsa <strong>Robar</strong>: robas cartas de tu mazo hasta volver a tener tu mano completa (normalmente 4).</p>
        <p>Y le toca al siguiente jugador.</p>
      </>
    ),
  },
  {
    title: 'Tu Guía de Villano',
    visual: (
      <div className="howto-guide">
        <div className="howto-guide-avatar" style={{ '--villain': PLUGINS[0]?.color } as CSSProperties}>
          <img src={assetUrl(`villains/${PLUGINS[0]?.id}.webp`)} alt="" />
        </div>
      </div>
    ),
    text: (
      <>
        <p>Tu retrato, abajo junto a la mano, abre tu <strong>Guía de Villano</strong>: tu objetivo, cuánto te falta y consejos de estrategia. Pasa el ratón por encima para ver tu progreso.</p>
        <p>Toca cualquier carta para verla en grande. ¡Y a por todas!</p>
      </>
    ),
  },
];

/**
 * "Cómo jugar": presentación de los pasos del juego en diapositivas (flechas, puntos o teclado).
 * Se abre desde la pantalla de inicio y desde la barra de herramientas de la partida.
 */
export function HowToPlayModal({ onClose }: { onClose: () => void }) {
  const [idx, setIdx] = useState(0);
  const [tipsReset, setTipsReset] = useState(false);
  const last = SLIDES.length - 1;
  const slide = SLIDES[idx];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') setIdx(i => Math.min(last, i + 1));
      if (e.key === 'ArrowLeft') setIdx(i => Math.max(0, i - 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [last]);

  return (
    <ModalStage
      zClass="z-120"
      onDismiss={onClose}
      eyebrow={`Cómo jugar · ${idx + 1} de ${SLIDES.length}`}
      title={slide.title}
      widthClass="max-w-xl"
      actions={
        <>
          <button className="btn btn--secondary" onClick={() => setIdx(i => i - 1)} disabled={idx === 0}>
            <ChevronLeft className="w-4 h-4" /> Anterior
          </button>
          {idx < last
            ? <button className="btn btn--primary" onClick={() => setIdx(i => i + 1)}>Siguiente <ChevronRight className="w-4 h-4" /></button>
            : <button className="btn btn--primary" onClick={onClose}>¡A jugar!</button>}
        </>
      }
    >
      <div key={idx} className="howto-slide">
        <div className="howto-visual">{slide.visual}</div>
        <div className="howto-text">{slide.text}</div>
        {idx === last && (
          <button type="button" className="first-tip-off" disabled={tipsReset}
            onClick={() => { resetTips(); setTipsReset(true); }}>
            {tipsReset ? 'Consejos activados: saldrán de nuevo durante la partida' : 'Volver a ver los consejos durante la partida'}
          </button>
        )}
      </div>
      <div className="howto-dots" role="tablist" aria-label="Pasos">
        {SLIDES.map((s, i) => (
          <button key={s.title} role="tab" aria-selected={i === idx} aria-label={s.title}
            className={`howto-dot ${i === idx ? 'is-on' : ''}`} onClick={() => setIdx(i)} />
        ))}
      </div>
    </ModalStage>
  );
}
