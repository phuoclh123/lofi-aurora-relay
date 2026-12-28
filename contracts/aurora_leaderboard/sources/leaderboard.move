/// Lofi: Aurora Relay — Daily Challenge leaderboard (GĐ3b, testnet).
///
/// Who can write: ANYONE, but only with a valid Ed25519 signature from
/// the verifier server over (board_id, player, day, score,
/// replay_hash). The server recomputes the score by re-simulating the
/// replay, so the signature is the proof. The signature binds this
/// Board object and ctx.sender(), so a signed payload cannot be
/// submitted by another wallet or on another Board deployment; the
/// used-replay table stops the exact same replay being scored twice,
/// even across days. Top 10 keeps only each wallet's best score.
/// Only today/yesterday (UTC, by Clock) can be submitted.
/// Replay verification blocks score forgery, not bots, and does NOT
/// stop replay copying: a copied replay with a harmless extra input
/// has a different hash. Day D inputs must stay unpublished (API,
/// Walrus, ghost) until the server closes day D at 00:15 UTC on D+1.
///
/// NOT DEPLOYED YET. Deploy steps: server/README.md.
module aurora_leaderboard::leaderboard {
    use std::bcs;
    use sui::clock::Clock;
    use sui::ed25519;
    use sui::event;
    use sui::table::{Self, Table};

    const EBadSignature: u64 = 1;
    const EReplayUsed: u64 = 2;
    const EBadHashLength: u64 = 3;
    const EBadPubkeyLength: u64 = 4;
    const EDayClosed: u64 = 5;

    const DAY_MS: u64 = 86_400_000;

    const TOP_N: u64 = 10;
    // Message domain — must match DOMAIN in server/verifier.js.
    const DOMAIN: vector<u8> = b"AURORA_RELAY_V1";

    public struct AdminCap has key, store { id: UID }

    public struct Entry has copy, drop, store {
        player: address,
        score: u64,
        replay_hash: vector<u8>,
    }

    public struct Board has key {
        id: UID,
        /// Raw 32-byte Ed25519 public key of the verifier server.
        /// Set/rotated only by AdminCap holder; starts empty, and no
        /// score can be submitted until it is set.
        server_pubkey: vector<u8>,
        /// day (days since Unix epoch, UTC) -> top entries, score desc.
        days: Table<u64, vector<Entry>>,
        /// replay_hash -> true once scored. Global, not per-day.
        used_replays: Table<vector<u8>, bool>,
    }

    public struct ScoreSubmitted has copy, drop {
        player: address,
        day: u64,
        score: u64,
        replay_hash: vector<u8>,
    }

    fun init(ctx: &mut TxContext) {
        let board = Board {
            id: object::new(ctx),
            server_pubkey: vector[],
            days: table::new(ctx),
            used_replays: table::new(ctx),
        };
        transfer::share_object(board);
        transfer::transfer(AdminCap { id: object::new(ctx) }, ctx.sender());
    }

    /// Admin only: set/rotate the verifier server's public key.
    public fun set_server_pubkey(
        _cap: &AdminCap,
        board: &mut Board,
        pubkey: vector<u8>,
    ) {
        assert!(pubkey.length() == 32, EBadPubkeyLength);
        board.server_pubkey = pubkey;
    }

    /// Message layout — MUST match buildMessage() in server/verifier.js:
    /// "AURORA_RELAY_V1" || board_id(32) || player(32) || day u64 LE
    /// || score u64 LE || replay_hash(32)  = 127 bytes.
    fun build_message(
        board_id: address,
        player: address,
        day: u64,
        score: u64,
        replay_hash: &vector<u8>,
    ): vector<u8> {
        let mut msg = DOMAIN;
        msg.append(bcs::to_bytes(&board_id));
        msg.append(bcs::to_bytes(&player));
        append_u64_le(&mut msg, day);
        append_u64_le(&mut msg, score);
        msg.append(*replay_hash);
        msg
    }

    fun append_u64_le(msg: &mut vector<u8>, v: u64) {
        let mut i = 0;
        while (i < 8) {
            msg.push_back(((v >> (i * 8)) & 0xff) as u8);
            i = i + 1;
        };
    }

    /// Submit a server-signed Daily score. Permissionless to call;
    /// the signature is the gate. Reverts on a closed day (not today
    /// or yesterday UTC by Clock), bad signature, wrong sender/Board,
    /// or an already-used replay. Note the server stops signing
    /// yesterday after 00:15 UTC; the contract accepting yesterday
    /// all day only lets an already-signed payload land late.
    public fun submit_score(
        board: &mut Board,
        clock: &Clock,
        day: u64,
        score: u64,
        replay_hash: vector<u8>,
        signature: vector<u8>,
        ctx: &mut TxContext,
    ) {
        let board_id = object::id_address(board);
        submit_internal(
            board, board_id, clock, day, score, replay_hash, signature, ctx,
        )
    }

    fun submit_internal(
        board: &mut Board,
        board_id: address,
        clock: &Clock,
        day: u64,
        score: u64,
        replay_hash: vector<u8>,
        signature: vector<u8>,
        ctx: &mut TxContext,
    ) {
        let today = clock.timestamp_ms() / DAY_MS;
        assert!(day == today || day + 1 == today, EDayClosed);
        assert!(replay_hash.length() == 32, EBadHashLength);
        assert!(!board.used_replays.contains(replay_hash), EReplayUsed);
        let msg = build_message(board_id, ctx.sender(), day, score, &replay_hash);
        assert!(
            ed25519::ed25519_verify(&signature, &board.server_pubkey, &msg),
            EBadSignature,
        );
        board.used_replays.add(replay_hash, true);
        insert_entry(board, day, Entry {
            player: ctx.sender(),
            score,
            replay_hash,
        });
        event::emit(ScoreSubmitted {
            player: ctx.sender(), day, score, replay_hash,
        });
    }

    /// Insert keeping score-desc order, truncate to TOP_N, and keep
    /// only each wallet's highest score for the day: a lower/equal
    /// score from a wallet already on the board changes nothing; a
    /// higher score replaces that wallet's old entry.
    fun insert_entry(board: &mut Board, day: u64, entry: Entry) {
        if (!board.days.contains(day)) {
            board.days.add(day, vector[]);
        };
        let entries = board.days.borrow_mut(day);
        let mut i = 0;
        while (i < entries.length()) {
            if (entries[i].player == entry.player) {
                if (entry.score <= entries[i].score) return;
                entries.remove(i);
                break
            };
            i = i + 1;
        };
        let mut pos = entries.length();
        i = 0;
        while (i < entries.length()) {
            if (entry.score > entries[i].score) { pos = i; break };
            i = i + 1;
        };
        entries.insert(entry, pos);
        while (entries.length() > TOP_N) {
            entries.pop_back();
        };
    }

    // ---- views ----
    public fun top10(board: &Board, day: u64): vector<Entry> {
        if (board.days.contains(day)) *board.days.borrow(day) else vector[]
    }

    public fun is_replay_used(board: &Board, replay_hash: vector<u8>): bool {
        board.used_replays.contains(replay_hash)
    }

    public fun entry_player(e: &Entry): address { e.player }
    public fun entry_score(e: &Entry): u64 { e.score }
    public fun entry_replay_hash(e: &Entry): vector<u8> { e.replay_hash }

    #[test_only]
    public fun init_for_test(ctx: &mut TxContext) { init(ctx) }

    /// Test-only: same submit path with an explicit Board ID, so a
    /// signature generated by server/verifier.js buildMessage() for a
    /// known Board ID can be embedded as a test vector. Production
    /// submit_score always passes object::id_address(board).
    #[test_only]
    public fun submit_score_with_board_id_for_test(
        board: &mut Board,
        board_id: address,
        clock: &Clock,
        day: u64,
        score: u64,
        replay_hash: vector<u8>,
        signature: vector<u8>,
        ctx: &mut TxContext,
    ) {
        submit_internal(board, board_id, clock, day, score, replay_hash, signature, ctx)
    }

    #[test_only]
    public fun insert_for_test(board: &mut Board, day: u64, player: address, score: u64) {
        insert_entry(board, day, Entry { player, score, replay_hash: vector[] });
    }
}
