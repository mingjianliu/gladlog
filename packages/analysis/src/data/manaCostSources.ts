// Only activation is curated. Targets, slots, sign and PvP magnitude come
// from SpellEffect through the talent inventory compiler. A learned button
// is never evidence of an active next-cast grant.
export const MANA_COST_SOURCES: Readonly<
  Record<
    string,
    {
      activation: "talent" | "pvp" | "next" | "form" | "summon" | "receipt";
      specs: readonly number[];
    }
  >
> = {
  // Inner Light can be toggled off. Evangelism affects two Radiances
  // during the observed buff, not every cast after talent selection.
  "355897": { activation: "form", specs: [256] },
  "472433": { activation: "form", specs: [256] },
  "1253093": { activation: "talent", specs: [264] },
  "114052": { activation: "form", specs: [264] },
  "1247166": { activation: "talent", specs: [257] },
  "200183": { activation: "form", specs: [257] },
  "325197": { activation: "summon", specs: [270] },
  "431715": { activation: "talent", specs: [1468] },
  "1270916": { activation: "talent", specs: [65] },
  "341167": { activation: "talent", specs: [256, 257, 258] },
  "376240": { activation: "talent", specs: [1468] },
  "233673": { activation: "pvp", specs: [105] },
  // actionResource must first prove the spendable layer from raw events.
  "114255": { activation: "receipt", specs: [256, 257] },
  "215769": { activation: "form", specs: [257] },
  "378081": { activation: "next", specs: [264] },
  "443454": { activation: "next", specs: [264] },
  "16870": { activation: "next", specs: [105] },
};

// Net spend below the predicted price in the season corpus. Not a claim
// about the cause: a concurrent return can resemble a price reduction.
// Recheck each on refresh before removing its uncertainty guard.
export const UNEXPLAINED_MANA_DEBITS = [
  "774", "82326", "77472", "61295", "467307", "197626", "275773", "1241413", "124682",
] as const;
