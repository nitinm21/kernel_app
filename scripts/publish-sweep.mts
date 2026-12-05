// Copy a finished sweep from data/ on this machine into the hosted store, so the hosted app can show and replay it.
// Published sweeps do not expire and are listed first.
//
//   node --env-file=.env.local --import tsx scripts/publish-sweep.mts <sweep-id>
//   node --env-file=.env.local --import tsx scripts/publish-sweep.mts --remove <sweep-id>
//
// .env.local holds the store keys. Create it with: vercel env pull .env.local
import fs from 'node:fs/promises';
import path from 'node:path';
import { publishSweep, unpublishSweep } from '../src/lib/hosted';
import type { Sweep } from '../src/lib/types';

const args = process.argv.slice(2);
const remove = args[0] === '--remove';
const id = remove ? args[1] : args[0];
if (!id || !/^[\w-]+$/.test(id)) throw new Error('Usage: publish-sweep.mts [--remove] <sweep-id>');

if (remove) {
  console.log(`removed ${await unpublishSweep(id)} keys of ${id}`);
} else {
  const data = path.join(process.cwd(), 'data');
  const sweep = JSON.parse(await fs.readFile(path.join(data, 'sweeps', id, 'sweep.json'), 'utf8')) as Sweep;
  if (Object.values(sweep.runs).some((r) => r.status !== 'done')) throw new Error('This sweep still has runs in flight. Publish it when it is finished.');
  const res = await publishSweep(sweep, (rel) => fs.readFile(path.join(data, rel)).catch(() => null));
  console.log(`published "${sweep.query}" (${id}): ${Object.keys(sweep.runs).length} states, ${res.shots} screenshots, ${res.missing} missing`);
}
