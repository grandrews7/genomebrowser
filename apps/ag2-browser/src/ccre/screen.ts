/**
 * Reading a cCRE record the way SCREEN presents it.
 *
 * The bigBed the track draws is the Registry itself - the same file SCREEN
 * serves from - so every record already carries what a reader wants to know:
 * the accession, the classification, and the coordinates. What it does not
 * carry is the per-biosample evidence behind the call, and that lives in
 * SCREEN. Hence the link: this app says what the element is, SCREEN says why.
 *
 * Nothing here touches the network. Resolving an accession through SCREEN's
 * GraphQL API would need a key and a server to hold it; building the URL of a
 * page keyed by that accession needs neither.
 */

/**
 * What the eight classification codes mean.
 *
 * Spelled out because the codes are not self-explanatory to anyone who has not
 * read the Registry paper - `CA-H3K4me3` and `pELS` are the two that get
 * misread - and because the raw code stays visible beside the words, so a
 * reader who does know them loses nothing.
 *
 * These are the only eight that appear in the aggregate files: verified by
 * reading `GRCh38-cCREs.DCC.bigBed` over two regions and tallying the column.
 * The per-biosample files add inactive states, so an unknown code falls back
 * to itself rather than being dropped.
 */
const CCRE_CLASS_LABELS: Record<string, string> = {
  PLS: "Promoter-like",
  pELS: "Proximal enhancer-like",
  dELS: "Distal enhancer-like",
  "CA-H3K4me3": "Accessible with H3K4me3",
  "CA-CTCF": "Accessible with CTCF",
  "CA-TF": "Accessible with a TF",
  CA: "Accessible only",
  TF: "Bound by a TF only",
};

/** The classification in words, with the code it came from kept alongside. */
export function ccreClassLabel(ccreClass: string): string {
  const label = CCRE_CLASS_LABELS[ccreClass];
  return label === undefined ? ccreClass : `${label} (${ccreClass})`;
}

/**
 * Registry accessions: `EH38E1516972` for human, `EM10E0876543` for mouse.
 *
 * Checked rather than assumed because the name column is only an accession by
 * convention. A record whose name is something else - a per-biosample file, a
 * locally built bigBed with the same schema - would otherwise produce a link
 * to a SCREEN page that does not exist, and a dead link that looks live is
 * worse than no link.
 */
const ACCESSION = /^E[A-Z]\d{2}E\d+$/;

export function isCcreAccession(name: string): boolean {
  return ACCESSION.test(name);
}

/**
 * The SCREEN page for one cCRE, or undefined when there is nothing to link to.
 *
 * `assembly` is the name SCREEN uses in its own paths - `GRCh38`, `mm10` - not
 * the browser's assembly id, which is `hg38` for the same genome.
 */
export function screenCcreUrl(assembly: string, name: string): string | undefined {
  if (!isCcreAccession(name)) return undefined;
  return `https://screen.wenglab.org/${assembly}/ccre/${name}`;
}
