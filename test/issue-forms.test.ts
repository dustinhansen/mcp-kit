import { test } from "node:test";
import assert from "node:assert/strict";
import { checkIssueFormLabels, formLabels, labelsAfter, missingFormLabels } from "#dist/issue-forms.js";
import { tree } from "./tree.ts";

// 2 forms and a settings doc that agree, for the cases below.
const BUG = 'name: Bug report\nlabels: ["needs-triage", "bug"]\nbody: []\n';
const FEATURE = "name: Feature request\nlabels:\n  - needs-triage\n  - enhancement # a default\nbody: []\n";
const DOC = '```sh\ngh label create needs-triage --color ededed\ngh label delete "help wanted" --yes\n```\n';

const forms = (bug = BUG, feature = FEATURE) => [
  { path: "bug_report.yml", source: bug },
  { path: "feature_request.yml", source: feature },
];
const doc = (text = DOC) => ({ path: "docs/publishing.md", text });

test("the check returns a form's missing labels from a tree, and none from a clean one", (t) => {
  const broken = tree(t, {
    ".github/ISSUE_TEMPLATE/bug_report.yml": BUG.replace('"bug"', '"triaged"'),
    ".github/ISSUE_TEMPLATE/config.yml": "blank_issues_enabled: false\n",
    "docs/publishing.md": DOC,
  });
  assert.deepEqual(checkIssueFormLabels({ root: broken }), [
    ".github/ISSUE_TEMPLATE/bug_report.yml:2 triaged: not created in docs/publishing.md, and not a GitHub default it keeps",
  ]);

  const clean = tree(t, {
    ".github/ISSUE_TEMPLATE/bug_report.yml": BUG,
    ".github/ISSUE_TEMPLATE/feature_request.yml": FEATURE,
    "docs/publishing.md": DOC,
  });
  assert.deepEqual(checkIssueFormLabels({ root: clean, mustRead: [".github/ISSUE_TEMPLATE/bug_report.yml"] }), []);
  assert.deepEqual(checkIssueFormLabels({ root: clean, mustRead: [".github/ISSUE_TEMPLATE/config.yml"] }), [
    ".github/ISSUE_TEMPLATE/config.yml is not among the files the check reads",
  ]);
});

test("a form's labels are read as a flow list, a block list or a comma-separated string", () => {
  assert.deepEqual(formLabels(BUG), [[2, "needs-triage"], [2, "bug"]]);
  assert.deepEqual(formLabels(FEATURE), [[3, "needs-triage"], [4, "enhancement"]]);
  assert.deepEqual(formLabels("labels: bug\n"), [[1, "bug"]]);
  assert.deepEqual(formLabels('labels: "bug, needs-triage"\n'), [[1, "bug"], [1, "needs-triage"]]);
  assert.equal(formLabels("name: Question\nbody: []\n"), null);
  assert.deepEqual(formLabels("labels:\r\n  - bug # a default\r\n  - x\r\n"), [[2, "bug"], [3, "x"]]);
  assert.deepEqual(formLabels("labels: # set below\n  - bug\n"), [[2, "bug"]]);
  assert.deepEqual(formLabels("labels: # set below\r\n  - bug\r\n"), [[2, "bug"]]);
  assert.deepEqual(formLabels("labels: [bug] # a default\n"), [[1, "bug"]]);
});

test("a # inside a quoted label is part of the label, not a comment", () => {
  assert.deepEqual(formLabels('labels: "a #b"\n'), [[1, "a #b"]]);
  assert.deepEqual(formLabels("labels:\n  - 'a #b' # note\n"), [[2, "a #b"]]);
  assert.deepEqual(formLabels("labels: ['a #b', \"c #d\"] # note\n"), [[1, "a #b"], [1, "c #d"]]);
  assert.deepEqual(formLabels("labels:\n  - don't # note\n"), [[2, "don't"]]);
});

test("a form label the doc stops creating is caught", () => {
  const without = DOC.replace("gh label create needs-triage", "gh label create something-else");
  assert.deepEqual(missingFormLabels(forms(), doc(without)), [
    "bug_report.yml:2 needs-triage: not created in docs/publishing.md, and not a GitHub default it keeps",
    "feature_request.yml:3 needs-triage: not created in docs/publishing.md, and not a GitHub default it keeps",
  ]);
});

test("a form naming a default the doc deletes is caught", () => {
  const bug = BUG.replace('"bug"', '"help wanted", "wontfix"');
  assert.deepEqual(missingFormLabels(forms(bug), doc()), [
    "bug_report.yml:2 help wanted: not created in docs/publishing.md, and not a GitHub default it keeps",
  ]);
});

test("a form that names no labels, or a labels key the check reads as empty, is caught", () => {
  assert.deepEqual(missingFormLabels(forms("name: Bug\nlabels: []\n", "name: Feature\nbody: []\n"), doc()), [
    "bug_report.yml names no labels",
    "feature_request.yml names no labels",
  ]);
});

test("a gh label line is read past its flags and quotes", () => {
  const text = "gh label create --repo owner/server 'needs info' --color ededed\ngh label create -c ededed needs-triage --force\ngh label delete \"help wanted\" --yes\n";
  assert.deepEqual([...labelsAfter(text, "create")], ["needs info", "needs-triage"]);
  assert.deepEqual([...labelsAfter(text, "delete")], ["help wanted"]);
});

test("a repo with forms and no labels doc is told so, and one with no forms needs none", (t) => {
  const noDoc = tree(t, { ".github/ISSUE_TEMPLATE/bug_report.yml": BUG });
  assert.deepEqual(checkIssueFormLabels({ root: noDoc }), ["docs/publishing.md does not exist"]);
  const noForms = tree(t, { "README.md": "# server\n" });
  assert.deepEqual(checkIssueFormLabels({ root: noForms }), []);
});
