import { Panel, SectionLabel, Note } from "../../ui/Panel";
import { ActionButton } from "../../ui/ActionButton";
import { TextField } from "../../ui/NumField";
import { templatePdf } from "../../../lib/handfont/templatePdf";
import { CHARS, PAGES } from "../../../lib/handfont/charset";
import type { FontProject } from "../../../lib/handfont/project";
import { download } from "./common";

export default function TemplateStep({ project, setProject, next }: {
  project: FontProject; setProject: (p: FontProject) => void; next: () => void;
}) {
  return (
    <div className="flex flex-wrap justify-center gap-5">
      <Panel className="max-w-md">
        <SectionLabel first>Your font</SectionLabel>
        <TextField label="Font name" value={project.name} onChange={(v) => setProject({ ...project, name: v })} />
        <SectionLabel>Print the template</SectionLabel>
        <p className="text-sm">
          {PAGES} Letter pages, {CHARS.length} boxes: A to Z, a to z, 0 to 9, punctuation, and the Spanish accents, ñ, ¿ and ¡.
        </p>
        <div className="flex flex-wrap gap-3">
          <ActionButton onClick={() => download(`handwriting-template-${slug(project.name)}.pdf`, templatePdf(project.name) as BlobPart, "application/pdf")}>
            Download template PDF
          </ActionButton>
          <ActionButton onClick={next}>I've filled it in</ActionButton>
        </div>
        <Note>Any print size works: the scanner maps the page from its corner squares.</Note>
      </Panel>
      <Panel className="max-w-md">
        <SectionLabel first>Filling it in</SectionLabel>
        <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
          <li>Use a dark felt-tip or marker. Ballpoint works, but traces thinner.</li>
          <li>One character per box. Stay inside the light blue lines.</li>
          <li>Capitals sit on the solid baseline and reach the top dotted line. Lowercase reaches the middle line; g, j, p, q, y drop below.</li>
          <li>Leave a box empty to skip that character.</li>
          <li>Scan at 300 dpi or take a photo straight on, in even light, with all four black corner squares showing.</li>
        </ol>
      </Panel>
    </div>
  );
}

function slug(s: string) {
  return (s || "my-hand").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "my-hand";
}
