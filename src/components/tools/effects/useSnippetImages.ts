import { useEffect, useState } from "react";
import { makeSnippetImages, type MadeImages, type SourceImage } from "../../../lib/effects/exports";
import type { EffectDef, Params } from "../../../lib/effects/types";

/**
 * The effect's extra snippet images (e.g. ink plates) for the current image, or null
 * while they're being made or when the effect needs none. Remade only when the image
 * or the effect's cache key changes, not on every slider move.
 */
export function useSnippetImages(effect: EffectDef | null, image: SourceImage | null, params: Params): MadeImages | null {
  const spec = effect?.snippetImages;
  const key = spec && effect ? `${effect.id}|${spec.cacheKey(params)}` : "";
  const [made, setMade] = useState<{ key: string; image: SourceImage; out: MadeImages } | null>(null);

  useEffect(() => {
    if (!spec || !image) return;
    let alive = true;
    makeSnippetImages(spec, image, params)
      .then((out) => { if (alive) setMade({ key, image, out }); })
      .catch(() => { /* the snippet just stays empty */ });
    return () => { alive = false; };
    // params is read only for the parts that cacheKey covers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, image, spec]);

  if (!spec || !image || !made || made.key !== key || made.image !== image) return null;
  return made.out;
}
