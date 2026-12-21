// GNOME Shell search provider for GJSGebra.
//
// D-Bus activated the moment the user starts typing in the overview, so this
// process stays light: it only evaluates arithmetic itself (math-expr.js) and
// has no GTK, kernel or Giac dependency. Activating a result spawns the real
// app with an argument so the kernel does the actual work.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { evaluate, isFunctionOfX, formatNumber } from './math-expr.js';

const BUS_NAME = 'io.github.lin_calvin.gjsgebra.SearchProvider';
const OBJECT_PATH = '/io/github/lin_calvin/gjsgebra/SearchProvider';

const INTERFACE_XML = `
<node>
  <interface name="org.gnome.Shell.SearchProvider2">
    <method name="GetInitialResultSet">
      <arg type="as" name="terms" direction="in"/>
      <arg type="as" name="results" direction="out"/>
    </method>
    <method name="GetSubsearchResultSet">
      <arg type="as" name="previous_results" direction="in"/>
      <arg type="as" name="terms" direction="in"/>
      <arg type="as" name="results" direction="out"/>
    </method>
    <method name="GetResultMetas">
      <arg type="as" name="identifiers" direction="in"/>
      <arg type="aa{sv}" name="metas" direction="out"/>
    </method>
    <method name="ActivateResult">
      <arg type="s" name="identifier" direction="in"/>
      <arg type="as" name="terms" direction="in"/>
      <arg type="u" name="timestamp" direction="in"/>
    </method>
    <method name="LaunchSearch">
      <arg type="as" name="terms" direction="in"/>
      <arg type="u" name="timestamp" direction="in"/>
    </method>
  </interface>
</node>`;

const hostDir = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const modulePath = ARGV[0];

/** @return argv that starts the GUI app with the given arguments */
function launchCommand(args) {
    const installed = '/app/bin/gjsgebra';
    if (GLib.file_test(installed, GLib.FileTest.IS_EXECUTABLE)) {
        return [installed, ...args];
    }
    // development tree: re-invoke this interpreter with the same module
    return [GLib.find_program_in_path('gjs') || 'gjs', '-m',
        hostDir + '/gtk-app.js', modulePath, ...args];
}

function analyse(term) {
    const text = term.trim();
    if (!text) {
        return null;
    }
    // y = x^2 and friends: keep the right-hand side
    const rhs = text.replace(/^\s*y\s*=\s*/i, '');
    const value = evaluate(text);
    if (value !== null) {
        return { kind: 'calc', expr: text, value };
    }
    if (isFunctionOfX(rhs)) {
        return { kind: 'plot', expr: rhs };
    }
    return null;
}

function encodeId(info) {
    return info.kind + ':' + encodeURIComponent(info.expr);
}

function decodeId(id) {
    const colon = String(id).indexOf(':');
    if (colon < 0) {
        return null;
    }
    const kind = id.slice(0, colon);
    if (kind !== 'calc' && kind !== 'plot') {
        return null;
    }
    try {
        return { kind, expr: decodeURIComponent(id.slice(colon + 1)) };
    } catch (e) {
        return null;
    }
}

function resultsFor(terms) {
    const info = analyse((terms || []).join(' '));
    return info ? [encodeId(info)] : [];
}

let loop = null;
let children = 0;

function launchApp(args) {
    try {
        const proc = Gio.Subprocess.new(launchCommand(args), Gio.SubprocessFlags.NONE);
        children++;
        proc.wait_async(null, () => {
            children--;
            if (children === 0 && loop) {
                loop.quit();
            }
        });
    } catch (e) {
        printerr('search-provider: cannot launch app: ' + e);
    }
}

/** a{sv} entry for aa{sv}: plain object whose values are GVariants */
function meta(fields) {
    const dict = {};
    for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined && value !== null) {
            dict[key] = new GLib.Variant('s', String(value));
        }
    }
    return dict;
}

const implementation = {
    GetInitialResultSet(terms) {
        return resultsFor(terms);
    },

    GetSubsearchResultSet(previous, terms) {
        // Recompute instead of narrowing previous: the result id contains the
        // expression, so it only appears once the expression becomes valid (and
        // then differs from anything previous). Filtering against an empty
        // prefix result set would mean an expression typed character by
        // character never produces a result, while pasting it works.
        return resultsFor(terms);
    },

    GetResultMetas(identifiers) {
        const metas = [];
        for (const id of identifiers || []) {
            const info = decodeId(id);
            if (!info) {
                continue;
            }
            if (info.kind === 'calc') {
                const value = evaluate(info.expr);
                const formatted = value === null ? '' : formatNumber(value);
                metas.push(meta({
                    id,
                    name: info.expr + ' = ' + formatted,
                    description: 'Evaluate · GJSGebra',
                    clipboardText: formatted,
                }));
            } else {
                metas.push(meta({
                    id,
                    name: 'Plot y = ' + info.expr,
                    description: 'Graph in GJSGebra',
                }));
            }
        }
        // the reply is the out-arg tuple, not the bare array
        return new GLib.Variant('(aa{sv})', [metas]);
    },

    ActivateResult(identifier) {
        const info = decodeId(identifier);
        if (!info) {
            return;
        }
        launchApp(info.kind === 'calc' ? ['--calc', info.expr] : ['--plot', info.expr]);
    },

    LaunchSearch(terms) {
        launchApp(['--search', (terms || []).join(' ')]);
    },
};

let exporter = null;

function onBusAcquired(connection) {
    exporter = Gio.DBusExportedObject.wrapJSObject(INTERFACE_XML, implementation);
    exporter.export(connection, OBJECT_PATH);
}

function onNameLost() {
    printerr('search-provider: lost ' + BUS_NAME);
    if (loop) {
        loop.quit();
    }
}

// Entry point: this file is its own process, D-Bus activated by the shell.
loop = new GLib.MainLoop(null, false);
Gio.bus_own_name(Gio.BusType.SESSION, BUS_NAME, Gio.BusNameOwnerFlags.NONE,
    (connection) => onBusAcquired(connection), null, onNameLost);
// stay alive while a launched window is open, then let the bus deactivate us
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
    if (children === 0 && loop) {
        loop.quit();
    }
    return GLib.SOURCE_REMOVE;
});
loop.run();
