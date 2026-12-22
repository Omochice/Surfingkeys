/** Step to the neighbouring entry extending `prefix`, wrapping around a slot for `prefix` itself. */
function rotateInput(
  inputs: string[],
  curr: number,
  options: { backward: boolean; prefix?: string | undefined },
): [string | undefined, number] {
  const { backward, prefix } = options;
  let list = inputs;
  if (prefix) {
    list = inputs.filter((l) => l.indexOf(prefix) === 0 && l !== prefix);
    if (curr > list.length) {
      curr = list.length;
    }
  }
  const delta = backward ? -1 : 1;
  const length = list.length + 1; // +1 for empty input
  curr = (curr + length + delta) % length;
  return [curr < list.length ? list[curr] : prefix, curr];
}

export { rotateInput };
