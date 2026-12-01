import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { MAINNET_PINS } from "@/lib/rollup/pins";
import { mainnetRelayTerms, type BuiltTransaction } from "@/lib/transfer/payments";
import { sponsoredRefusal, type SponsoredContext } from "@/lib/transfer/sponsored";

/**
 * Two answers the real service gave on 2026-12-01 for an owner with no funds
 * (the owner key is not known to anyone), with the pinned mainnet mint,
 * validator, sponsor and fee account. The sponsor's signature in each is real.
 */
const OWNER = "4dg47dQZJ7QzFGSvwNgzQiPc696aVgQNwBPbwcurMfRy";
const ATOMS = 2_500_000n;

const DEPOSIT: BuiltTransaction = {
  kind: "deposit",
  version: "legacy",
  transactionBase64:
    "Ai0Hav7ijWNi1Tkxkncv/puEJG2cQdGd4f/qIkAEKmVgfDTNCIkHGxox91JIUXdHwCyS61hfJ0AnjrpOfj9B1Q8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgEIGbAkOI5TF9Os7Kc3l7SUh/PxsgMdICUS/qrzBMKMlq+UNfggyHSMc8XU8kJv4Jib7hrHWsXx4TS95vM/G/hB4HAcXeSp0Xejcv9+GEJLmnF4Gikoc1Ar3C8C9REEtaO3NDLBp5o1VuQduXmsp5t8UqpzEJUfdKuBYHx3HPrMUEr/MvWiPldxW0GZO3HDcGgZBRr7JPZvjqA/tt/GF6TjDGVpEbJC5KiVndSw+Tzg65J4iTUkgNddddi5VoY9dmBDdW5UxsY7F+Ug4IBR8JRoT2WRX/0PPIPy77EfNEshiAGCdSVrNsI7EMj3AWGgsHyOcKkvPj1/AidSGi6C0c1QrIiMCwYDwuQUqROhbXb+dIsIFx7S/N+l7+/tUfEBQRDtPqOO8uyCYBwrrFhBvsyjx6wAkNv9Et3pBqbTFu8ANXdqpmDyrTG/dYUH3uw4mS2mNHXSvcnYjvx4s4pnqbxSZC+ozZzEF5PkXygM7Qyo9IQcj4vE7pk6O0jsC17jy6pMzKrFEy3z1fNQfALtLldFwj+3873KeHVcpiEDNZJ1UB9ZwBQAjbW40ILt0Avsaeo/cIhLBf0TAZYWp2atS/T0Mm7LRJJTPfp54cfe05CP+2R7NQPSjv46ZU39xtr8wggsHNbXpVNHBfIAjW92Vsh4/2ry1tmwO/Ds1lQjzn64HIOG4WqPOKkYqL7/dwou52sJFW43dUyAqodDZ1ZGGMUvVrsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEYi3rQjTTdDtWM8Ndu6emCIKQ1J4GaJtIop7oeq2NQ6iKEKxCGYAdb2ah08BpjAZqmv1Nm0/OdHl43RBajUZ1KMlyWPTiSJ8bs9ECkUjg2DC1oTmdr/EIQEjnvY2+n4WbW3AOHyVzrAzAYiATRKz5e4NQbrjOUZmMxifhiTgKc+xvp6877brTo9ZfNqq8l0MbG75MLS9uDkfKYCA0UvXWEGgMjqc8qs4R3wwbjA5S+tEeosbADCgH3g7wblh8dfRwbd9uHXZaGT2cvhRs7reawctIXtX1s3kTqM9YV+/wCpzSVVj6FSptZpWM3cYhFcKM4TpC5J4VeKMeUpl8riC8cFGAMMDQEJA0ANAwAAAAAAFwUDAAEWEQEAFwUDEAAREwIGABcIAAMXCAYFFREhBAU9RxqFnnMuaAvJWPhBByuPP7wZc5vml8TGgRJvjB90FxMABA8HAgEXCQsKFRQRDBYYEgwOLRgYKBEeoCUmAAAAAAAFPUcahZ5zLmgLyVj4QQcrjz+8GXOb5pfExoESb4wfdA==",
  sendTo: "base",
  recentBlockhash: "Eoobc29Bft44FiguyuZXvptJ7ay2A6gK24UetxWP7sPL",
  lastValidBlockHeight: 454116219,
  requiredSigners: ["CrankS2fXgMGvQJ3VBrZmRfGrfogDY6pq5YcgkPEpSNf", OWNER],
  validator: "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo",
};

const WITHDRAW: BuiltTransaction = {
  kind: "withdraw",
  version: "legacy",
  transactionBase64:
    "Ao1fAdJ/ZBDphcd4DHNblM6qJao72Wob/RRYsKYLmsCmRg1wv0FKzuaDuSXkgJv2+UE8OowwDUblu5CMdvvcrgsAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgEGFbAkOI5TF9Os7Kc3l7SUh/PxsgMdICUS/qrzBMKMlq+UNfggyHSMc8XU8kJv4Jib7hrHWsXx4TS95vM/G/hB4HAq7Mk8njNF7pbqsij4lgye1xNkcl2EOcjiZQB9+kDdEjLBp5o1VuQduXmsp5t8UqpzEJUfdKuBYHx3HPrMUEr/MvWiPldxW0GZO3HDcGgZBRr7JPZvjqA/tt/GF6TjDGU/xthUVGtsYFvnHKfgVGzDR1B0DO8ZB7DYZnU1v9hO3V1H6j91/VD0AeXkACU+4lB3lN6mSExZxIKTVf6jB9I7aRGyQuSolZ3UsPk84OuSeIk1JIDXXXXYuVaGPXZgQ3VuVMbGOxflIOCAUfCUaE9lkV/9DzyD8u+xHzRLIYgBgnkrLKlNunXaI/ET7Di1XuGlOIIwc92NRmj/tvcVzLidkLQXHBcH5NgjPIhyQjml8Z77px91ubi/OtRUR2W+bOyMCwYDwuQUqROhbXb+dIsIFx7S/N+l7+/tUfEBQRDtPpTrjmJGsSYE3kiDNRRv5Xwt8HDav6x5NPD2XrmHafgvqsUTLfPV81B8Au0uV0XCP7fzvcp4dVymIQM1knVQH1nAFACNtbjQgu3QC+xp6j9wiEsF/RMBlhanZq1L9PQybgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAjJclj04kifG7PRApFI4NgwtaE5na/xCEBI572Nvp+Fm1twDh8lc6wMwGIgE0Ss+XuDUG64zlGZjMYn4Yk4CnPsb6evO+2606PWXzaqvJdDGxu+TC0vbg5HymAgNFL11hBoDI6nPKrOEd8MG4wOUvrRHqLGwAwoB94O8G5YfHX0cG3fbh12Whk9nL4UbO63msHLSF7V9bN5E6jPWFfv8AqaRL1F+J4ForclU5/8V24MUa/tWj9G/fpRM749xL6dloBBQDDQ4BCQNADQMAAAAAABMFAwABEg8BABMIAAMTCwgHEQ8hBAU9RxqFnnMuaAvJWPhBByuPP7wZc5vml8TGgRJvjB90ExAABAUJDAETBgoCERAPDRIULRrIyUkyoCUmAAAAAAAFPUcahZ5zLmgLyVj4QQcrjz+8GXOb5pfExoESb4wfdA==",
  sendTo: "base",
  recentBlockhash: "C4LvjkKmQBjyJQNhdya8k5JA1ZR3393x8srXaeYDpbe7",
  lastValidBlockHeight: 454116222,
  requiredSigners: ["CrankS2fXgMGvQJ3VBrZmRfGrfogDY6pq5YcgkPEpSNf", OWNER],
  validator: "MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo",
};

const context: SponsoredContext = {
  owner: new PublicKey(OWNER),
  mint: new PublicKey(MAINNET_PINS.usdcMint),
  validator: new PublicKey(MAINNET_PINS.validator),
  relay: mainnetRelayTerms(),
};

describe("what the real service built, judged by the pinned mainnet terms", () => {
  it("accepts the real deposit, byte for byte, its sponsor signature valid", async () => {
    expect(
      await sponsoredRefusal(context, DEPOSIT, { kind: "deposit", atoms: ATOMS }),
    ).toHaveProperty("verified");
  });

  it("accepts the real withdrawal, byte for byte, its sponsor signature valid", async () => {
    expect(
      await sponsoredRefusal(context, WITHDRAW, { kind: "withdraw", atoms: ATOMS }),
    ).toHaveProperty("verified");
  });

  it("refuses them for another amount, another owner or the other kind", async () => {
    expect(
      await sponsoredRefusal(context, DEPOSIT, { kind: "deposit", atoms: ATOMS + 1n }),
    ).toHaveProperty("refusal");
    expect(
      await sponsoredRefusal({ ...context, owner: PublicKey.unique() }, WITHDRAW, {
        kind: "withdraw",
        atoms: ATOMS,
      }),
    ).toHaveProperty("refusal");
    expect(
      await sponsoredRefusal(context, DEPOSIT, { kind: "withdraw", atoms: ATOMS }),
    ).toHaveProperty("refusal");
  });

  it("refuses them under a sponsor or fee account that is not the pinned one", async () => {
    const other = { ...mainnetRelayTerms(), sponsor: PublicKey.unique() };
    expect(
      await sponsoredRefusal({ ...context, relay: other }, DEPOSIT, {
        kind: "deposit",
        atoms: ATOMS,
      }),
    ).toHaveProperty("refusal");
    const elsewhere = { ...mainnetRelayTerms(), feeAccount: PublicKey.unique() };
    expect(
      await sponsoredRefusal({ ...context, relay: elsewhere }, DEPOSIT, {
        kind: "deposit",
        atoms: ATOMS,
      }),
    ).toHaveProperty("refusal");
  });
});
