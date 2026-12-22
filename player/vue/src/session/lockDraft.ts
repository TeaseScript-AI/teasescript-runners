import { reactive } from "vue";

/**
 * What the player typed in a lock step's dialog (`LockDialog.vue`): kept in the page's memory only, by the session per
 * dialog, so that it outlives the dialog's closing during Debug's rewind's hold (#5997); never stored or sent. `moment`
 * is `null` until the dialog sets its suggested moment.
 */
export interface LockDraft {
  password: string;
  repeated: string;
  moment: string | null;
  timed: boolean;
  publicKeyText: string;
  publicKeysChecked: boolean;
  keyText: string;
}

/** An empty draft, as a dialog opens with. */
export function newLockDraft(): LockDraft {
  return reactive({
    password: "",
    repeated: "",
    moment: null,
    timed: true,
    publicKeyText: "",
    publicKeysChecked: false,
    keyText: "",
  });
}
