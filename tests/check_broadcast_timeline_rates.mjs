// Read-only release gate: current Director cannot author every client-required
// delivery clock. Do not replace a fractional source clock with an integer.
import assert from 'node:assert/strict';
import {DIRECTOR_RATES} from '../web/director_timeline.js';
const required=[{numerator:24000,denominator:1001},{numerator:24,denominator:1},
  {numerator:25,denominator:1},{numerator:30000,denominator:1001}];
const missing=required.filter(rate=>!DIRECTOR_RATES.includes(rate.numerator/rate.denominator));
const labels=missing.map(rate=>rate.numerator+'/'+rate.denominator);
console.log(JSON.stringify({mode:'H3 Director',required,missing:labels}));
if(process.argv.includes('--strict'))assert.deepEqual(labels,[],'Director must expose exact input/delivery clocks before film/TV qualification');
