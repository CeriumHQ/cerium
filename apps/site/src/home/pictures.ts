import { getImage } from "astro:assets";
import spots from "./spots.json";

export type Pair = { light: string; dark: string };
/** The window at several sizes, and the parts of it that come up close. */
export type Worn = { set: Pair; src: Pair; close: Record<string, Pair> };

type File = { default: ImageMetadata };
const files = import.meta.glob<File>("../media/app/*.webp", { eager: true });
const widths = [1000, 1600, 2200, 2880];

/** A picture of the app, for light and for dark. */
const both = (name: string) => ({
  light: files[`../media/app/${name}-light.webp`]!.default,
  dark: files[`../media/app/${name}-dark.webp`]!.default,
});
export const piece = (name: string): Pair => {
  const { light, dark } = both(name);
  return { light: light.src, dark: dark.src };
};

export async function worn(): Promise<Worn> {
  const { light, dark } = both("window");
  const [day, night] = await Promise.all(
    [light, dark].map((src) => getImage({ src, width: 1600, widths, quality: 86, format: "webp" })),
  );
  return {
    set: { light: day!.srcSet.attribute, dark: night!.srcSet.attribute },
    src: { light: day!.src, dark: night!.src },
    close: Object.fromEntries(spots.map(({ id }) => [id, piece(`window-${id}`)])),
  };
}
