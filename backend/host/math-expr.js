// Tiny arithmetic evaluator for the GNOME Shell search provider.
//
// It deliberately has no dependency on the GeoGebra kernel: the provider is
// D-Bus activated on the first keystroke in the overview, and booting the GWT
// kernel plus Giac there would take seconds. The app does the real evaluation
// once a result is activated. Angle unit is degrees, matching GeoGebra's default.

const DEG = Math.PI / 180;

const CONSTANTS = {
    pi: Math.PI,
    e: Math.E,
    tau: 2 * Math.PI,
};

const FUNCTIONS = {
    sin: (x) => Math.sin(x * DEG),
    cos: (x) => Math.cos(x * DEG),
    tan: (x) => Math.tan(x * DEG),
    asin: (x) => Math.asin(x) / DEG,
    acos: (x) => Math.acos(x) / DEG,
    atan: (x) => Math.atan(x) / DEG,
    sinh: Math.sinh,
    cosh: Math.cosh,
    tanh: Math.tanh,
    sqrt: Math.sqrt,
    cbrt: Math.cbrt,
    abs: Math.abs,
    ln: Math.log,
    log: Math.log10,
    log2: Math.log2,
    log10: Math.log10,
    exp: Math.exp,
    floor: Math.floor,
    ceil: Math.ceil,
    round: Math.round,
    sign: Math.sign,
    sqr: (x) => x * x,
    min: Math.min,
    max: Math.max,
};

function tokenize(text) {
    const tokens = [];
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === ' ' || c === '\t') {
            i++;
            continue;
        }
        if (c === '×' || c === '·') {
            tokens.push({ type: 'op', value: '*' });
            i++;
            continue;
        }
        if (c === '÷') {
            tokens.push({ type: 'op', value: '/' });
            i++;
            continue;
        }
        if (c === '−') {
            tokens.push({ type: 'op', value: '-' });
            i++;
            continue;
        }
        if (c === 'π') {
            tokens.push({ type: 'name', value: 'pi' });
            i++;
            continue;
        }
        if (c === '√') {
            tokens.push({ type: 'name', value: 'sqrt' });
            i++;
            continue;
        }
        if ((c >= '0' && c <= '9') || c === '.') {
            let j = i;
            while (j < text.length && /[0-9.]/.test(text[j])) {
                j++;
            }
            if (j < text.length && (text[j] === 'e' || text[j] === 'E')
                && /[0-9+-]/.test(text[j + 1] || '')) {
                j++;
                if (text[j] === '+' || text[j] === '-') {
                    j++;
                }
                while (j < text.length && /[0-9]/.test(text[j])) {
                    j++;
                }
            }
            const value = Number(text.slice(i, j));
            if (!Number.isFinite(value)) {
                return null;
            }
            tokens.push({ type: 'number', value });
            i = j;
            continue;
        }
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) {
            let j = i;
            while (j < text.length && /[a-zA-Z0-9_]/.test(text[j])) {
                j++;
            }
            tokens.push({ type: 'name', value: text.slice(i, j).toLowerCase() });
            i = j;
            continue;
        }
        if ('+-*/^%(),'.includes(c)) {
            tokens.push({ type: 'op', value: c });
            i++;
            continue;
        }
        return null;
    }
    return tokens;
}

/**
 * Evaluates an arithmetic expression in degrees.
 *
 * @param text expression
 * @param vars values for plain identifiers (e.g. { x: 2 })
 * @return the value, or null if the text is not a valid expression
 */
export function evaluate(text, vars = {}) {
    const tokens = tokenize(String(text));
    if (!tokens || tokens.length === 0) {
        return null;
    }
    let pos = 0;
    const peek = () => tokens[pos];
    const take = () => tokens[pos++];

    function parseExpression() {
        let value = parseTerm();
        for (;;) {
            const t = peek();
            if (t && t.type === 'op' && (t.value === '+' || t.value === '-')) {
                take();
                const rhs = parseTerm();
                value = t.value === '+' ? value + rhs : value - rhs;
                continue;
            }
            return value;
        }
    }

    function parseTerm() {
        let value = parseUnary();
        for (;;) {
            const t = peek();
            if (t && t.type === 'op' && (t.value === '*' || t.value === '/' || t.value === '%')) {
                take();
                const rhs = parseUnary();
                if (t.value === '*') {
                    value *= rhs;
                } else if (t.value === '/') {
                    value /= rhs;
                } else {
                    value %= rhs;
                }
                continue;
            }
            // implicit multiplication: 2pi, 3(4+5), 2x
            if (t && (t.type === 'number' || t.type === 'name'
                || (t.type === 'op' && t.value === '('))) {
                value *= parseUnary();
                continue;
            }
            return value;
        }
    }

    function parseUnary() {
        const t = peek();
        if (t && t.type === 'op' && (t.value === '-' || t.value === '+')) {
            take();
            const value = parseUnary();
            return t.value === '-' ? -value : value;
        }
        return parsePower();
    }

    function parsePower() {
        const base = parsePrimary();
        const t = peek();
        if (t && t.type === 'op' && t.value === '^') {
            take();
            return Math.pow(base, parseUnary());
        }
        return base;
    }

    function parsePrimary() {
        const t = take();
        if (!t) {
            return NaN;
        }
        if (t.type === 'number') {
            return t.value;
        }
        if (t.type === 'op' && t.value === '(') {
            const value = parseExpression();
            const close = take();
            if (!close || close.type !== 'op' || close.value !== ')') {
                throw new Error('unbalanced');
            }
            return value;
        }
        if (t.type === 'name') {
            if (peek() && peek().type === 'op' && peek().value === '(') {
                take();
                const args = [];
                if (!(peek() && peek().type === 'op' && peek().value === ')')) {
                    args.push(parseExpression());
                    while (peek() && peek().type === 'op' && peek().value === ',') {
                        take();
                        args.push(parseExpression());
                    }
                }
                const close = take();
                if (!close || close.type !== 'op' || close.value !== ')') {
                    throw new Error('unbalanced');
                }
                const fn = FUNCTIONS[t.value];
                if (!fn) {
                    throw new Error('unknown function');
                }
                return fn(...args);
            }
            if (Object.prototype.hasOwnProperty.call(vars, t.value)) {
                return vars[t.value];
            }
            if (Object.prototype.hasOwnProperty.call(CONSTANTS, t.value)) {
                return CONSTANTS[t.value];
            }
            throw new Error('unknown name');
        }
        throw new Error('unexpected token');
    }

    try {
        const value = parseExpression();
        if (pos !== tokens.length) {
            return null;
        }
        return Number.isFinite(value) ? value : null;
    } catch (e) {
        return null;
    }
}

/**
 * @param text candidate expression
 * @return whether it is a non-constant function of x
 */
export function isFunctionOfX(text) {
    const a = evaluate(text, { x: 0.5 });
    const b = evaluate(text, { x: 1.7 });
    return a !== null && b !== null && Math.abs(a - b) > 1e-12;
}

/** @return a short plain-text rendering of a number */
export function formatNumber(value) {
    if (Number.isInteger(value) && Math.abs(value) < 1e15) {
        return String(value);
    }
    return String(Number(value.toPrecision(12)));
}
