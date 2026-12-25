// Storage predeploy guard: the default bucket of mabala-f2d65 is shared with Mabala, and its rules
// (including SeloNaChipa's paths) are deployed from the Mabala repository's storage.rules. A plain
// `firebase deploy` (or `--only storage`) from here would replace them with SeloNaChipa's paths only
// and break Mabala's uploads. firebase.json keeps "storage" for the emulators only.
console.error("\nRefused: Storage rules are not deployed from the SeloNaChipa repository.\n" +
  "The default bucket of mabala-f2d65 is shared with Mabala; deploying here would replace Mabala's Storage rules.\n" +
  "Deploy storage.rules from the Mabala repository (it includes SeloNaChipa's paths). Use --only firestore,database,functions,hosting.\n");
process.exit(1);
