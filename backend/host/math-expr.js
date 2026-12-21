// Tiny arithmetic evaluator for the GNOME Shell search provider.
//
// It deliberately has no dependency on the GeoGebra kernel: the provider is
// D-Bus activated on the first keystroke in the overview, and booting the GWT
// kernel plus Giac there would take seconds. The app does the real evaluation
// once a result is activated. Angle unit is degrees, matching GeoGebra's default.
//
// Parsing is separated from evaluation: whether something is a function of x
// must be a purely syntactic question, since its domain (ln(x), sqrt(x-1), ...)
// cannot be sampled reliably.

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
 * Parses an arithmetic expression into an AST, without evaluating it.
 *
 * @param text expression
 * @return the AST root, or null if the text is not syntactically valid
 */
function parse(text) {
    const tokens = tokenize(String(text));
    if (!tokens || tokens.length === 0) {
        return null;
    }
    let pos = 0;
    const peek = () => tokens[pos];
    const take = () => tokens[pos++];

    function parseExpression() {
        let node = parseTerm();
        for (;;) {
            const t = peek();
            if (t && t.type === 'op' && (t.value === '+' || t.value === '-')) {
                take();
                node = { kind: 'binary', op: t.value, left: node, right: parseTerm() };
                continue;
            }
            return node;
        }
    }

    function parseTerm() {
        let node = parseUnary();
        for (;;) {
            const t = peek();
            if (t && t.type === 'op' && (t.value === '*' || t.value === '/' || t.value === '%')) {
                take();
                node = { kind: 'binary', op: t.value, left: node, right: parseUnary() };
                continue;
            }
            // implicit multiplication: 2pi, 3(4+5), 2x
            if (t && (t.type === 'number' || t.type === 'name'
                || (t.type === 'op' && t.value === '('))) {
                node = { kind: 'binary', op: '*', left: node, right: parseUnary() };
                continue;
            }
            return node;
        }
    }

    function parseUnary() {
        const t = peek();
        if (t && t.type === 'op' && (t.value === '-' || t.value === '+')) {
            take();
            return { kind: 'unary', op: t.value, operand: parseUnary() };
        }
        return parsePower();
    }

    function parsePower() {
        const base = parsePrimary();
        const t = peek();
        if (t && t.type === 'op' && t.value === '^') {
            take();
            return { kind: 'binary', op: '^', left: base, right: parseUnary() };
        }
        return base;
    }

    function parsePrimary() {
        const t = take();
        if (!t) {
            throw new Error('unexpected end');
        }
        if (t.type === 'number') {
            return { kind: 'number', value: t.value };
        }
        if (t.type === 'op' && t.value === '(') {
            const node = parseExpression();
            const close = take();
            if (!close || close.type !== 'op' || close.value !== ')') {
                throw new Error('unbalanced');
            }
            return node;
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
                return { kind: 'call', name: t.value, args };
            }
            return { kind: 'name', name: t.value };
        }
        throw new Error('unexpected token');
    }

    try {
        const node = parseExpression();
        if (pos !== tokens.length || node === null) {
            return null;
        }
        return node;
    } catch (e) {
        return null;
    }
}

function evaluateNode(node, vars) {
    switch (node.kind) {
    case 'number':
        return node.value;
    case 'name':
        if (Object.prototype.hasOwnProperty.call(vars, node.name)) {
            return vars[node.name];
        }
        if (Object.prototype.hasOwnProperty.call(CONSTANTS, node.name)) {
            return CONSTANTS[node.name];
        }
        throw new Error('unknown name');
    case 'call': {
        const fn = FUNCTIONS[node.name];
        if (!fn) {
            throw new Error('unknown function');
        }
        return fn(...node.args.map((arg) => evaluateNode(arg, vars)));
    }
    case 'unary': {
        const value = evaluateNode(node.operand, vars);
        return node.op === '-' ? -value : value;
    }
    case 'binary': {
        const left = evaluateNode(node.left, vars);
        const right = evaluateNode(node.right, vars);
        switch (node.op) {
        case '+': return left + right;
        case '-': return left - right;
        case '*': return left * right;
        case '/': return left / right;
        case '%': return left % right;
        case '^': return Math.pow(left, right);
        default: throw new Error('unknown operator');
        }
    }
    default:
        throw new Error('unknown node');
    }
}

/**
 * Evaluates an arithmetic expression in degrees.
 *
 * @param text expression
 * @param vars values for plain identifiers (e.g. { x: 2 })
 * @return the value, or null if the text is not a valid expression
 */
export function evaluate(text, vars = {}) {
    const node = parse(text);
    if (!node) {
        return null;
    }
    try {
        const value = evaluateNode(node, vars);
        return Number.isFinite(value) ? value : null;
    } catch (e) {
        return null;
    }
}

/** @return whether the AST only uses x, known constants and known functions */
function validatePlotNode(node, state) {
    switch (node.kind) {
    case 'number':
        return true;
    case 'name':
        if (node.name === 'x') {
            state.usesX = true;
            return true;
        }
        return Object.prototype.hasOwnProperty.call(CONSTANTS, node.name);
    case 'call':
        if (!Object.prototype.hasOwnProperty.call(FUNCTIONS, node.name) || node.args.length === 0) {
            return false;
        }
        return node.args.every((arg) => validatePlotNode(arg, state));
    case 'unary':
        return validatePlotNode(node.operand, state);
    case 'binary':
        return validatePlotNode(node.left, state) && validatePlotNode(node.right, state);
    default:
        return false;
    }
}

/**
 * @param text candidate expression
 * @return whether it is syntactically a non-constant function of x; the
 * domain is deliberately not evaluated
 */
export function isFunctionOfX(text) {
    const node = parse(text);
    if (!node) {
        return false;
    }
    const state = { usesX: false };
    return validatePlotNode(node, state) && state.usesX;
}

/** @return a short plain-text rendering of a number */
export function formatNumber(value) {
    if (Number.isInteger(value) && Math.abs(value) < 1e15) {
        return String(value);
    }
    return String(Number(value.toPrecision(12)));
}
