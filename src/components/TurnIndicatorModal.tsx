import type { PlayerState } from '../core/types';
import { getPlugin } from '../core/villains/registry';
import { ModalStage } from './shared/ModalStage';
import { assetUrl } from '../lib/assets';
import type { CSSProperties } from 'react';

interface Props {
  player: PlayerState;
  isOpen: boolean;
  onClose: () => void;
}

export function TurnIndicatorModal({ player, isOpen, onClose }: Props) {
  const plugin = getPlugin(player.villainId);

  if (!isOpen) return null;

  return (
    <ModalStage
      zClass="z-[9999]"
      onDismiss={onClose}
      eyebrow="Turno de"
      title={<span className="turn-indicator-name" style={{ '--villain': plugin.color, textShadow: `0 2px 4px rgba(0,0,0,0.9), 0 0 36px ${plugin.color}cc, 0 0 70px rgba(230,196,106,0.3)` } as CSSProperties}>{player.name}</span>}
      subtitle={<span className="turn-indicator-sub">{plugin.name}</span>}
      widthClass="max-w-xl"
      actions={<button onClick={onClose} className="btn btn--primary turn-indicator-btn">Aceptar</button>}
    >
      {/* Entrada (2026-12-22): el retrato del villano aparece con un anillo de su color que se expande,
          el nombre entra deslizándose y una franja de luz lo cruza. */}
      <div className="turn-indicator-portrait" style={{ '--villain': plugin.color } as CSSProperties} aria-hidden="true">
        <span className="turn-indicator-ring" />
        <img src={assetUrl(`villains/${player.villainId}.webp`)} alt="" />
      </div>
    </ModalStage>
  );
}
