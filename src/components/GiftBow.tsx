import { usePrefs } from '../store/prefs';

/** How much work a feature that other editors charge for took: silver < pink (AI) < gold (makeup). */
export type GiftTier = 'silver' | 'pink' | 'gold';

/** Tools that are paid / «Pro» in other editors, by tool id (the ids the toolbars already use). */
const GIFTS: Record<string, GiftTier> = {
  // gold: the makeup studio, the most work of all
  makeup: 'gold', byhand: 'gold',
  // pink: on-device AI
  aifx: 'pink', bg: 'pink', cutout: 'pink', erase: 'pink', upscale: 'pink', captions: 'pink', transcript: 'pink',
  portrait: 'pink', retouch: 'pink', face: 'pink', skin: 'pink', liquify: 'pink', auto: 'pink', silence: 'pink',
  isolate: 'pink', voice: 'pink', track: 'pink', reframe: 'pink', integrate: 'pink', extract: 'pink', light: 'pink',
  // silver: the classic «Pro» extras
  effects: 'silver', filters: 'silver', looks: 'silver', curve: 'silver', curves: 'silver', mask: 'silver',
  textures: 'silver', stickers: 'silver', anim: 'silver', freeze: 'silver', reverse: 'silver', voiceover: 'silver',
  mosaic: 'silver', frames: 'silver',
};
export const giftOf = (id: string): GiftTier | undefined => GIFTS[id];

const TEXT: Record<GiftTier, string> = {
  silver: 'Regalo: en otros editores esto es de pago',
  pink: 'Regalo: IA que en otros editores es de pago, aquí gratis y en tu dispositivo',
  gold: 'Regalo de oro: en otros editores esto es de pago, y es lo que más trabajo ha llevado',
};

/** A small gift bow on the corner of a tool button («this is paid elsewhere, here it's a present»). The button needs
 *  `position: relative` (styles.css gives it to any button holding one). */
export default function GiftBow({ id, tier }: { id?: string; tier?: GiftTier }) {
  const on = usePrefs((s) => s.giftBows);
  const t = tier ?? (id ? GIFTS[id] : undefined);
  if (!on || !t) return null;
  return (
    <span className="gift-bow" data-tier={t} title={TEXT[t]} aria-label={TEXT[t]}>
      <svg viewBox="0 0 24 18" aria-hidden="true">
        <path className="gb-loop" d="M12 9C9 3 3 1.5 2.4 5.2 1.9 8.3 6.5 9.6 12 9ZM12 9c3-6 9-7.5 9.6-3.8C22.1 8.3 17.5 9.6 12 9Z" />
        <path className="gb-tail" d="M11 9.6 7.6 16.6l2.6-.9 1.3 2.2.9-8.3ZM13 9.6l3.4 7-2.6-.9-1.3 2.2-.9-8.3Z" />
        <circle className="gb-knot" cx="12" cy="9" r="2.1" />
      </svg>
    </span>
  );
}
