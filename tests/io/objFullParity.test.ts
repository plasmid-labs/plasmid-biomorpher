import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createMeshBuffers } from '../../src/anatomy/meshBuffers';
import { rebuildMorphology } from '../../src/anatomy/morphology';
import { computeRestNormals } from '../../src/anatomy/normals';
import { buildOBJ } from '../../src/io/objExporter';
import { captureSettings, parseSettings, type StudioSettings } from '../../src/io/stateSerializer';
import { createDefaultState, STUDIO_VERSION } from '../../src/state/studioState';

const root = join(__dirname, '..', '..');

interface GoldenObjSummary {
  sha256: string;
  byteLength: number;
}

function readJson<T>(rel: string): T {
  return JSON.parse(readFileSync(join(root, rel), 'utf8')) as T;
}

describe('S2 + S5 full OBJ parity', () => {
  for (const name of ['default', 'profile'] as const) {
    it(`rebuilds the ${name} profile and exports a byte-identical rest-pose OBJ`, () => {
      const settings = readJson<StudioSettings>(`tests/fixtures/golden/io/${name}.json`);
      const expected = readJson<GoldenObjSummary>(`tests/fixtures/golden/io/${name}.obj.json`);

      const parsed = parseSettings(settings, createDefaultState());
      expect(parsed).not.toBeNull();
      expect(parsed?.camera).toBeDefined();
      if (!parsed?.camera) return;

      const buffers = createMeshBuffers();
      rebuildMorphology(
        buffers,
        parsed.state.part,
        parsed.state.anatomy,
        parsed.state.texture.baseHex,
        parsed.state.viewMode,
        false,
      );
      const bodyNormals = computeRestNormals(buffers);
      const metaJson = JSON.stringify(captureSettings(parsed.state, parsed.camera));
      const objText = buildOBJ({
        buffers,
        bodyNormals,
        metaJson,
        part: parsed.state.part,
        deformed: false,
        normals: true,
        baseName: 'golden',
      });

      expect(
        objText.startsWith(
          `# BioMorph 3D ${STUDIO_VERSION} parametric anatomy export\n# BIOMORPH_META:{"app":"BioMorph3D","version":"${STUDIO_VERSION}",`,
        ),
      ).toBe(true);

      const v37ParityText = objText
        .replace(
          `# BioMorph 3D ${STUDIO_VERSION} parametric anatomy export`,
          '# BioMorph 3D v3.7 parametric anatomy export',
        )
        .replace(`"version":"${STUDIO_VERSION}"`, '"version":"v3.7"');
      const bytes = Buffer.from(v37ParityText, 'utf8');
      expect(bytes.byteLength).toBe(expected.byteLength);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(expected.sha256);
    });
  }
});
