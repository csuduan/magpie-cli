/** 公共 API（库方式使用时 import 这些）。 */
export { VERSION, NAME } from './version.js';
export { CliError, EXIT, maskSecret, maskValueTree, confirm } from './ui.js';
export { sha256, canonicalHash, canonicalEqual, stableStringify, getByPath } from './canon.js';
export { atomicWrite, readFileIfExists, expandHome, displayPath, withLock } from './fsx.js';
export { setJsoncValue, removeJsoncValue, getJsoncValue, JsoncEditError } from './jsonc.js';
export { setTomlEntries, removeTomlTable, getTomlTable, parseToml, TomlEditError } from './toml.js';
export { setYamlEntries, removeYamlEntries, removeYamlTable, getYamlTable, YamlEditError } from './yaml.js';
export { getJsoncTable, setJsoncEntries, removeJsoncEntries, removeJsoncTable } from './jsonc.js';
export type { JsoncEditResult } from './jsonc.js';
export type { TomlEditResult } from './toml.js';
export type { YamlEditResult } from './yaml.js';
export {
  loadConfig,
  saveConfig,
  resolveSettings,
  normalizeServer,
  cliHome,
  configFileOf,
  stateFileOf,
  backupsDirOf,
} from './config.js';
export type { MagpieCliConfig, AgentOverride, ResolvedSettings } from './config.js';
export { readState, recordEntry, removeEntries } from './state.js';
export type { CliState, EntryRecord } from './state.js';
export { createBackup, listBackups, loadManifest, restoreBackup, pruneBackups } from './backup.js';
export type { BackupManifest, BackupSummary } from './backup.js';
export { builtinAdapters, collectAdapters, adapterEnabled, inferFormat } from './agents/adapters.js';
export type { AgentAdapter, McpTarget, EnvTarget, FileFormat, FileRef, ProviderTarget } from './agents/adapters.js';
export { hubUrl, buildMcpEntry, buildCodexTableEntries, isSameGatewayHubUrl, extractEntryUrl } from './agents/shapes.js';
export type { EntryShape } from './agents/shapes.js';
export {
  buildOpencodeProvider,
  buildOpencodeModelValue,
  buildCodexProvider,
  buildCodexModelKeys,
  buildClaudeModelKeys,
  buildPiProvider,
  buildPiModelKeys,
  buildDshProvider,
  buildDshModelKeys,
  buildHermesProvider,
  buildHermesModelKeys,
  openAiBase,
} from './agents/providers.js';
export { buildClaudeEnvKeys } from './agents/envkeys.js';
export { probeHub, extractWithheldTools } from './mcp.js';
export type { ProbeResult, ProbeStatus } from './mcp.js';
export { probeGateway, listGatewayModels } from './server.js';
export { planSync, planUnlink, formatPlan } from './plan.js';
export type { Plan, PlanOp, SyncOptions, UnlinkOptions } from './plan.js';
export { applyPlan, recordApplied, verifyOp } from './apply.js';
export type { ApplyOutcome } from './apply.js';
