import { Fragment } from "react";
import { SHORTCUT_HELP } from "../domain/viewGestures";

const KEY_SEPARATOR = /(\s+\+\s+|\s+\/\s+|\s+或\s+)/;
const GESTURE_PHRASE = /(拖放|拖动|拖拽|捏合|双指|单指|长按|双击|滚轮|中键|右键|点击)/;

function renderShortcutKeys(keys: string) {
  return keys.split(KEY_SEPARATOR).map((part, index) => {
    if (!part) return null;
    if (KEY_SEPARATOR.test(part)) {
      return <Fragment key={index}>{part}</Fragment>;
    }
    if (GESTURE_PHRASE.test(part)) {
      return <span key={index} className="shortcut-gesture">{part}</span>;
    }
    return <kbd key={index}>{part}</kbd>;
  });
}

/** 快捷键与手势说明，放在 Dialog 里显示。内容来自 domain/viewGestures 的 SHORTCUT_HELP。 */
export function ShortcutHelp() {
  return (
    <div className="shortcut-help" data-shortcut-help>
      {SHORTCUT_HELP.map((group) => (
        <section key={group.title}>
          <h3>{group.title}</h3>
          <dl>
            {group.rows.map((row) => (
              <div key={row.keys} style={{ display: "contents" }}>
                <dt>{renderShortcutKeys(row.keys)}</dt>
                <dd>{row.action}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <p className="shortcut-help-foot">在输入框里打字时，单键快捷键不会触发；Ctrl / Alt 组合键只用于撤销、复制等，不会占用浏览器自己的快捷键。</p>
    </div>
  );
}
