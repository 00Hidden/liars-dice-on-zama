export type QualityTier = "low" | "medium" | "high";

export type TierSettings = { grassBlades: number; dprCap: number; transmission: boolean; effects: boolean };

export const TIERS: Record<QualityTier, TierSettings> = {
  high: { grassBlades: 60_000, dprCap: 2, transmission: true, effects: true },
  medium: { grassBlades: 35_000, dprCap: 1.5, transmission: true, effects: true },
  low: { grassBlades: 20_000, dprCap: 1, transmission: false, effects: false },
};

/** Wrapper-internal props of the 3D screen (not part of GameScreenProps). */
/**
 * "plates" (default): the card room as pre-rendered pictures and one intro clip, with live dice on
 * top. "lawn" is the first scene, kept behind `?style=lawn`.
 */
export type SceneStyle = "plates" | "lawn";

export type Scene3DExtras = { forcedTier?: QualityTier; onFallback?: () => void; sceneStyle?: SceneStyle };
