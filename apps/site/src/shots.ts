// Palette-keyed app captures, loaded on demand when switching themes or opening an inactive hero view.
export const appShots = import.meta.glob<string>("./media/app/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});

export const shotUrl = (shot: string, palette: string, phone = false): string | undefined =>
  appShots[`./media/app/${shot}-${palette}${phone ? "-phone" : ""}.webp`];
