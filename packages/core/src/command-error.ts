export type CommandErrorCode =
  | "invalid_command"
  | "unknown_sequence"
  | "unknown_track"
  | "unknown_item"
  | "unknown_transition"
  | "project_mismatch"
  | "unknown_asset"
  | "asset_in_use"
  | "bad_index"
  | "structural_key"
  | "invalid_project";

export class CommandError extends Error {
  readonly code: CommandErrorCode;

  constructor(code: CommandErrorCode, message: string) {
    super(message);
    this.name = "CommandError";
    this.code = code;
  }
}
