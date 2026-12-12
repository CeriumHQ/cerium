export interface Size {
  readonly cols: number;
  readonly rows: number;
}

let lastFitted: Size = { cols: 100, rows: 20 };

/** The size a terminal was last fitted to, which a new one opens at, to draw its first prompt at the width it will have. */
export const fittedSize = (): Size => lastFitted;

/** Records the size a terminal was just fitted to. */
export const setFittedSize = (size: Size): void => {
  lastFitted = size;
};
