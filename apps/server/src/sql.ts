// SQL in pieces that carry their own values, for queries that repeat a condition. Values are always bound.
type Value = string | number | null;

export class Sql {
  readonly text: string;
  readonly params: readonly Value[];
  constructor(text: string, params: readonly Value[] = []) {
    this.text = text;
    this.params = params;
  }
}

/** Text that is part of the query, such as a column name. Never pass it anything that comes from a request. */
export const raw = (text: string) => new Sql(text);

/** sql`ts >= ${from} AND ${condition}`: another piece is inserted as it is, and anything else is bound. */
export const sql = (strings: TemplateStringsArray, ...values: (Sql | Value)[]): Sql => {
  let text = strings[0] ?? "";
  const params: Value[] = [];
  for (const [i, value] of values.entries()) {
    if (value instanceof Sql) {
      text += value.text;
      params.push(...value.params);
    } else {
      text += "?";
      params.push(value);
    }
    text += strings[i + 1] ?? "";
  }
  return new Sql(text, params);
};

export const join = (pieces: readonly Sql[], separator: string) =>
  new Sql(
    pieces.map((x) => x.text).join(separator),
    pieces.flatMap((x) => x.params),
  );
