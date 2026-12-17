"""The size shown in Studio must match the model graph on the Python host."""
import json
from math import log
from pathlib import Path
from runpy import run_path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[1]
resolution_size = run_path(str(ROOT / "artist_studio/resolution.py"))["resolution_size"]


class RatioRasterTests(unittest.TestCase):
    def test_grids_and_frontend_parity(self):
        cases = [[ratio, mp, step] for ratio in (1, 16/9, 9/16, 239/100, 100/239, 4, 0.25, 57, 1/57)
                 for mp in (0.25, 0.9, 1.35, 4, 8.35) for step in (16, 32, 64, 128)]
        script = """
          import fs from 'node:fs';
          import {resolutionSize} from './web/studio_resolution.js';
          const inputs=JSON.parse(fs.readFileSync(0,'utf8'));
          console.log(JSON.stringify(inputs.map(([ratio,mp,dimensionStep])=>{
            const {width,height}=resolutionSize(ratio,mp,{dimensionStep,minDimension:256,maxDimension:4096,maxPixels:8388608});
            return [width,height];
          })));
        """
        actual = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", script],
                                                    input=json.dumps(cases), text=True, cwd=ROOT))
        for (ratio, mp, step), frontend in zip(cases, actual, strict=True):
            with self.subTest(ratio=ratio, mp=mp, step=step):
                width, height = resolution_size(ratio, mp, step=step, min_dimension=256,
                                                max_dimension=4096, max_pixels=8_388_608)
                self.assertEqual(frontend, [width, height])
                self.assertTrue(256 <= min(width, height) <= max(width, height) <= 4096)
                self.assertEqual((width % step, height % step), (0, 0))
                self.assertLessEqual(width * height, 8_388_608)

    def test_side_limit_and_coarse_grid(self):
        limits = dict(step=32, min_dimension=256, max_dimension=4096, max_pixels=8_388_608)
        self.assertEqual(resolution_size(4, 8, **limits), (4096, 1024))
        self.assertEqual(resolution_size(1/4, 8, **limits), (1024, 4096))
        self.assertEqual(resolution_size(16/9, 8.2944, **dict(limits, step=16)), (3840, 2160))
        self.assertEqual(resolution_size(16/9, 0.5184, **dict(limits, step=64)), (1024, 576))
        self.assertEqual(resolution_size(16/9, 0.1296, **limits), (512, 288))
        width, height = resolution_size(2.39, 5, **dict(limits, step=16))
        self.assertLess(abs(log(width / height / 2.39)), 0.005)
        self.assertLessEqual(abs(width * height - 5_000_000), 150_000)


if __name__ == "__main__":
    unittest.main()
