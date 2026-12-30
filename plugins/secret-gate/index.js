import { scanSource, scanArtifacts } from './scanner.js';
export async function onPreBuild({ utils }) {
  try {
    await scanSource(process.cwd());
    console.log('Secret gate: tracked source passed');
  } catch {
    utils.build.failBuild('Secret gate: tracked source blocked (detection or scanner failure)');
  }
}
export async function onPostBuild({ constants, utils }) {
  try {
    if (constants.FUNCTIONS_SRC && !constants.FUNCTIONS_DIST) throw new Error('Functions output missing');
    await scanArtifacts(constants.PUBLISH_DIR, constants.FUNCTIONS_DIST);
    console.log('Secret gate: deploy artifacts passed');
  } catch {
    utils.build.failBuild('Secret gate: deploy artifacts blocked (detection or scanner failure)');
  }
}
