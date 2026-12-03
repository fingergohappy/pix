import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stopDaemon, systemctlUser } from './client.js';
import { SYSTEMD_UNIT } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(__dirname, '..');
const SKILL_SRC = path.join(PACKAGE_ROOT, 'skills', 'pix');
const SYSTEMD_TMPL = path.join(PACKAGE_ROOT, 'systemd', 'pix.service.tmpl');

function currentHome(): string {
  return process.env.HOME?.trim() || os.homedir();
}

function defaultSkillParents(home: string): string[] {
  return [
    path.join(home, '.claude', 'skills'),
    path.join(home, '.gemini', 'config', 'skills'),
    path.join(home, '.codex', 'skills'),
    path.join(home, '.agents', 'skills'),
  ];
}

function installSkillInto(parentDir: string): string {
  fs.mkdirSync(parentDir, { recursive: true });
  const dst = path.join(parentDir, 'pix');
  try {
    const st = fs.lstatSync(dst);
    if (st.isSymbolicLink() || st.isFile()) {
      fs.unlinkSync(dst);
    } else if (st.isDirectory()) {
      fs.rmSync(dst, { recursive: true, force: true });
    }
  } catch {
    // destination does not exist yet
  }

  try {
    fs.symlinkSync(SKILL_SRC, dst, process.platform === 'win32' ? 'junction' : 'dir');
    return `Linked skill: ${dst} -> ${SKILL_SRC}`;
  } catch {
    fs.cpSync(SKILL_SRC, dst, { recursive: true });
    return `Copied skill: ${dst}`;
  }
}

export interface SetupOptions {
  noSystemd?: boolean;
  noSkills?: boolean;
  allSkills?: boolean;
  targetDir?: string;
}

export async function runSetup(opts: SetupOptions = {}): Promise<void> {
  const home = currentHome();

  if (!opts.noSkills) {
    if (!fs.existsSync(SKILL_SRC)) {
      throw new Error(`Bundled skill directory not found: ${SKILL_SRC}`);
    }
    const candidates = defaultSkillParents(home);
    const targets: string[] = [];

    if (opts.allSkills) {
      targets.push(...candidates);
    } else {
      for (const dir of candidates) {
        if (fs.existsSync(dir)) {
          targets.push(dir);
        }
      }
    }

    if (opts.targetDir) {
      const resolved = path.resolve(opts.targetDir);
      if (!targets.includes(resolved)) {
        targets.push(resolved);
      }
    }

    if (targets.length === 0) {
      console.log(
        'No existing agent skill directories found (~/.claude/skills, ~/.gemini/config/skills, ~/.codex/skills, ~/.agents/skills).'
      );
      console.log('Tip: run "pix setup --all" or "pix setup --target <dir>" to install skills.');
    } else {
      for (const dir of targets) {
        console.log(installSkillInto(dir));
      }
    }
  }

  if (!opts.noSystemd && process.platform === 'linux' && process.env.PIX_NO_SYSTEMD !== '1') {
    const envCheck = systemctlUser(['show-environment']);
    if (envCheck.status === 0 && fs.existsSync(SYSTEMD_TMPL)) {
      const systemdDir = path.join(home, '.config', 'systemd', 'user');
      fs.mkdirSync(systemdDir, { recursive: true });
      const unitPath = path.join(systemdDir, SYSTEMD_UNIT);
      const rendered = fs
        .readFileSync(SYSTEMD_TMPL, 'utf8')
        .replaceAll('@PROJECT_DIR@', PACKAGE_ROOT)
        .replaceAll('@NODE_BIN@', process.execPath);
      fs.writeFileSync(unitPath, rendered, 'utf8');
      systemctlUser(['daemon-reload']);
      const active = systemctlUser(['is-active', '--quiet', SYSTEMD_UNIT]);
      if (active.status === 0) {
        systemctlUser(['restart', SYSTEMD_UNIT]);
        console.log(`Updated & restarted systemd unit: ${unitPath}`);
      } else {
        console.log(`Installed systemd unit (on-demand): ${unitPath}`);
      }
    } else {
      console.log(
        'Skipping systemd --user (no active user bus; pix will use built-in detached daemon automatically).'
      );
    }
  } else if (process.platform !== 'linux' && !opts.noSystemd) {
    console.log(
      'Non-Linux host detected; pix will use built-in detached background daemon automatically.'
    );
  }
}

export async function runUninstall(): Promise<void> {
  const home = currentHome();
  const stopRes = await stopDaemon();
  if (stopRes.stopped) {
    console.log('Stopped running pix daemon.');
  }

  if (process.platform === 'linux' && process.env.PIX_NO_SYSTEMD !== '1') {
    const unitPath = path.join(home, '.config', 'systemd', 'user', SYSTEMD_UNIT);
    if (fs.existsSync(unitPath)) {
      fs.unlinkSync(unitPath);
      systemctlUser(['daemon-reload']);
      console.log(`Removed systemd unit: ${unitPath}`);
    }
  }

  for (const parentDir of defaultSkillParents(home)) {
    const dst = path.join(parentDir, 'pix');
    try {
      const st = fs.lstatSync(dst);
      if (st.isSymbolicLink()) {
        fs.unlinkSync(dst);
        console.log(`Removed skill link: ${dst}`);
      } else if (st.isDirectory() && fs.existsSync(path.join(dst, 'SKILL.md'))) {
        fs.rmSync(dst, { recursive: true, force: true });
        console.log(`Removed skill dir: ${dst}`);
      }
    } catch {
      // not present
    }
  }

  console.log(
    'Uninstall complete. If installed via npm, remove the CLI with: npm uninstall -g @fingergohappy/pix'
  );
}
