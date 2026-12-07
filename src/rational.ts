// Exact rational numbers for folding jBC numeric literals.

function gcd(a: bigint, b: bigint): bigint {
  if (a < 0n) a = -a;
  if (b < 0n) b = -b;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

/** An exact fraction over bigint, for the literal arithmetic jbcc folds. */
export class Rational {
  readonly numerator: bigint;
  readonly denominator: bigint;

  constructor(numerator: bigint, denominator: bigint = 1n) {
    if (denominator === 0n) throw new Error(`${numerator}/0: division by zero`);
    if (denominator < 0n) {
      numerator = -numerator;
      denominator = -denominator;
    }
    const g = gcd(numerator, denominator) || 1n;
    this.numerator = numerator / g;
    this.denominator = denominator / g;
  }

  /** A decimal literal: '12.50', '7' or '.5'. jbcc passes number tokens,
   * which are ASCII, so JavaScript's ASCII \d does for Python's Unicode one. */
  static parse(text: string): Rational {
    const match = /^\s*([+-]?)(\d*)(?:\.(\d*))?\s*$/.exec(text);
    if (!match || (match[2] === '' && (match[3] ?? '') === '')) {
      throw new SyntaxError(`not a decimal number: ${JSON.stringify(text)}`);
    }
    const whole = match[2] || '0';
    const fraction = match[3] ?? '';
    const sign = match[1] === '-' ? -1n : 1n;
    return new Rational(sign * BigInt(whole + fraction), 10n ** BigInt(fraction.length));
  }

  static of(value: number | bigint): Rational {
    return new Rational(BigInt(value));
  }

  add(other: Rational): Rational {
    return new Rational(
      this.numerator * other.denominator + other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  sub(other: Rational): Rational {
    return new Rational(
      this.numerator * other.denominator - other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  mul(other: Rational): Rational {
    return new Rational(this.numerator * other.numerator, this.denominator * other.denominator);
  }

  /** Throws for a zero divisor. */
  div(other: Rational): Rational {
    return new Rational(this.numerator * other.denominator, this.denominator * other.numerator);
  }

  /** this ** exponent for an integer exponent. */
  pow(exponent: bigint): Rational {
    if (exponent >= 0n) {
      return new Rational(this.numerator ** exponent, this.denominator ** exponent);
    }
    return new Rational(this.denominator ** -exponent, this.numerator ** -exponent);
  }

  neg(): Rational {
    return new Rational(-this.numerator, this.denominator);
  }

  abs(): Rational {
    return this.numerator < 0n ? this.neg() : this;
  }

  isZero(): boolean {
    return this.numerator === 0n;
  }

  compare(other: Rational): number {
    const left = this.numerator * other.denominator;
    const right = other.numerator * this.denominator;
    return left < right ? -1 : left > right ? 1 : 0;
  }

  equals(other: Rational): boolean {
    return this.numerator === other.numerator && this.denominator === other.denominator;
  }

  /** The integer part, truncated towards zero. */
  toBigInt(): bigint {
    return this.numerator / this.denominator;
  }

  /** "3" or "-3/2". */
  toString(): string {
    return this.denominator === 1n
      ? `${this.numerator}`
      : `${this.numerator}/${this.denominator}`;
  }
}
