import type { Migration } from '../migrate.ts';
import { initial } from './0001_initial.ts';
import { workflows } from './0002_workflows.ts';
import { engine } from './0003_engine.ts';
import { jobProbe } from './0004_job_probe.ts';
import { activation } from './0005_activation.ts';
import { plugins } from './0006_plugins.ts';
import { signingBlocklist } from './0007_signing_blocklist.ts';
import { libraryTrigger } from './0008_library_trigger.ts';
import { testEncode } from './0009_test_encode.ts';
import { outputProbe } from './0010_output_probe.ts';
import { runHours } from './0011_run_hours.ts';
import { pluginStartAttempts } from './0012_plugin_start_attempts.ts';
import { gpuFields } from './0013_gpu_fields.ts';
import { sourceDamaged } from './0014_source_damaged.ts';
import { outputFingerprint } from './0015_output_fingerprint.ts';
import { libraryWatch } from './0016_library_watch.ts';
import { restore } from './0017_restore.ts';
import { failureCode } from './0018_failure_code.ts';
import { jobMedia } from './0019_job_media.ts';
import { libraryBrowser } from './0020_library_browser.ts';
import { latestJob } from './0021_latest_job.ts';
import { nodeProblems } from './0022_node_problems.ts';
import { jobApprovals } from './0023_job_approvals.ts';
import { seenVersion } from './0024_seen_version.ts';
import { probeSummary } from './0025_probe_summary.ts';
import { approvalResume } from './0026_approval_resume.ts';
import { approvalRoom } from './0027_approval_room.ts';
import { clientErrorGroups } from './0028_client_error_groups.ts';
import { sidecarsOnlyIndex } from './0029_sidecars_only_index.ts';
import { pluginAttestedBy } from './0030_plugin_attested_by.ts';
import { auditLog } from './0031_audit_log.ts';
import { userRoles } from './0032_user_roles.ts';
import { actorTokens } from './0033_actor_tokens.ts';
import { userLinks } from './0034_user_links.ts';
import { scriptAcceptance } from './0035_script_acceptance.ts';
import { oidcIdentities } from './0036_oidc_identities.ts';
import { userLinkMethod } from './0037_user_link_method.ts';
import { workers } from './0038_workers.ts';

export const migrations: Migration[] = [
  initial,
  workflows,
  engine,
  jobProbe,
  activation,
  plugins,
  signingBlocklist,
  libraryTrigger,
  testEncode,
  outputProbe,
  runHours,
  pluginStartAttempts,
  gpuFields,
  sourceDamaged,
  outputFingerprint,
  libraryWatch,
  restore,
  failureCode,
  jobMedia,
  libraryBrowser,
  latestJob,
  nodeProblems,
  jobApprovals,
  seenVersion,
  probeSummary,
  approvalResume,
  approvalRoom,
  clientErrorGroups,
  sidecarsOnlyIndex,
  pluginAttestedBy,
  auditLog,
  userRoles,
  actorTokens,
  userLinks,
  scriptAcceptance,
  oidcIdentities,
  userLinkMethod,
  workers,
];
