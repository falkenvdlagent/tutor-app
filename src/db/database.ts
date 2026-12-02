export interface QueryResultRow {
  [column: string]: unknown;
}

export interface Database {
  query<R = QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ rows: R[] }>;
  /** Runs a statement string that may hold several commands, such as DDL. */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}
