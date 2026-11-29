import {describe, expect, it} from 'vitest';
import {rangeTicks, withSlippage} from '../learning/week-14/admin';

describe('диапазон позиции', () => {
  it('±7% вокруг текущего тика, кратно шагу 60', () => {
    const {lower, upper} = rangeTicks(-6916, 7, 60);
    expect(Math.abs(lower % 60)).toBe(0);
    expect(Math.abs(upper % 60)).toBe(0);
    expect(lower).toBeLessThan(-6916);
    expect(upper).toBeGreaterThan(-6916);
    // 1.0001^(upper − current) ≥ 1.07 и 1.0001^(lower − current) ≤ 0.93
    expect(1.0001 ** (upper + 6916)).toBeGreaterThanOrEqual(1.07);
    expect(1.0001 ** (lower + 6916)).toBeLessThanOrEqual(0.93);
  });

  it('не схлопывается при очень узком диапазоне', () => {
    const {lower, upper} = rangeTicks(0, 0.001, 60);
    expect(upper - lower).toBeGreaterThanOrEqual(60);
  });

  it('отклоняет неверную ширину', () => {
    expect(() => rangeTicks(0, 0, 60)).toThrow();
    expect(() => rangeTicks(0, 95, 60)).toThrow();
  });
});

describe('проскальзывание', () => {
  it('минимум на 1% меньше ожидаемого', () => {
    expect(withSlippage(1_000_000n, 1)).toBe(990_000n);
    expect(withSlippage(598_017_717n, 1)).toBe(592_037_539n);
  });

  it('отклоняет больше 10%', () => {
    expect(() => withSlippage(100n, 11)).toThrow();
  });
});
