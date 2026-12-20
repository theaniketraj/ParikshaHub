import { runScenario1 } from './scenario-1.js';
import { runScenario2 } from './scenario-2.js';
import { runScenario3 } from './scenario-3.js';
import { runScenario4 } from './scenario-4.js';
import { runScenario5 } from './scenario-5.js';
import { runScenario6, runScenario8, runScenario9, runScenario11 } from './scenario-6-8-9-11.js';
import { runScenario7 } from './scenario-7.js';
import { runScenario10 } from './scenario-10.js';
import { runScenario12, runScenario14, runScenario15, runScenario18 } from './scenario-12-14-15-18.js';
import { runScenario13 } from './scenario-13.js';
import { runScenario16, runScenario17 } from './scenario-16-17.js';

function parseArgs(argv: string[]): { action: string; target: string; seed: number } {
  const [, , action = 'run', target = '1', ...rest] = argv;
  let seed = 42;
  const seedIdx = rest.indexOf('--seed');
  if (seedIdx !== -1 && rest[seedIdx + 1]) {
    seed = Number(rest[seedIdx + 1]);
  }
  return { action, target, seed };
}

async function main(): Promise<void> {
  const { action, target, seed } = parseArgs(process.argv);
  if (action !== 'run') {
    throw new Error(`Unsupported action '${action}'. Usage: pnpm scenario run <1..18|all> --seed 42`);
  }

  const runners: Record<string, (s: number) => Promise<void>> = {
    '1': runScenario1,
    '2': runScenario2,
    '3': runScenario3,
    '4': runScenario4,
    '5': runScenario5,
    '6': runScenario6,
    '7': runScenario7,
    '8': runScenario8,
    '9': runScenario9,
    '10': runScenario10,
    '11': runScenario11,
    '12': runScenario12,
    '13': runScenario13,
    '14': runScenario14,
    '15': runScenario15,
    '16': runScenario16,
    '17': runScenario17,
    '18': runScenario18,
  };

  if (target === 'all') {
    for (const [id, fn] of Object.entries(runners)) {
      console.log(`=== Running Scenario ${id} ===`);
      await fn(seed);
    }
    return;
  }

  const runner = runners[target];
  if (!runner) {
    throw new Error(`Scenario '${target}' is not implemented. Available: ${Object.keys(runners).join(', ')}`);
  }

  await runner(seed);
}

main().catch((err) => {
  console.error('[SCENARIO FAIL]', err instanceof Error ? err.message : err);
  process.exit(1);
});
