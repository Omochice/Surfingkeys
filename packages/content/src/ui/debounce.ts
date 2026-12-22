/** A debounced callback whose pending run `cancel` discards. */
export type DebouncedFunction = {
  (): void;
  cancel: () => void;
};

/** Delay `fn` until `wait` milliseconds have passed without another call. */
export function debounce(fn: () => void, wait: number): DebouncedFunction {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const debounced = () => {
    if (timer != null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = undefined;
      fn();
    }, wait);
  };
  debounced.cancel = () => {
    if (timer != null) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  return debounced;
}
