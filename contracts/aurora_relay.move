/// DRAFT — not deployed. Designed for CLAY Hackathon III follow-up:
/// wallet is only needed to SAVE a score, never to play.
/// The ribbon-path hash lets a run be replay-verified off-chain later.
module aurora_relay::leaderboard {
    use std::string::String;
    use sui::event;

    const EScoreTooHigh: u64 = 1;
    /// 75s run ceiling: generous cap against obviously impossible scores.
    const MAX_SCORE: u64 = 60_000;

    public struct ScoreCard has key, store {
        id: UID,
        player: address,
        score: u64,
        lanterns: u64,
        best_combo: u64,
        rank: String,
        ribbon_hash: vector<u8>,
    }

    public struct ScoreSaved has copy, drop {
        player: address,
        score: u64,
        lanterns: u64,
    }

    public fun save_score(
        score: u64,
        lanterns: u64,
        best_combo: u64,
        rank: String,
        ribbon_hash: vector<u8>,
        ctx: &mut TxContext,
    ) {
        assert!(score <= MAX_SCORE, EScoreTooHigh);
        let card = ScoreCard {
            id: object::new(ctx),
            player: ctx.sender(),
            score,
            lanterns,
            best_combo,
            rank,
            ribbon_hash,
        };
        event::emit(ScoreSaved { player: ctx.sender(), score, lanterns });
        transfer::transfer(card, ctx.sender());
    }
}
