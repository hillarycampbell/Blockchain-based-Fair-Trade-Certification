;; PaymentDistributor.clar
;; This contract handles the distribution of payments in a fair trade system.
;; It manages escrow deposits from buyers, verifies conditions for release,
;; calculates and distributes base payments and premiums to farmers,
;; and logs all transactions for transparency.
;; Assumptions: Integrates with other contracts like CertificationIssuer.clar
;; and ProductTracker.clar via read-only calls (mocked in tests).

;; Constants for error codes
(define-constant ERR-UNAUTHORIZED u100)
(define-constant ERR-PAUSED u101)
(define-constant ERR-INVALID-AMOUNT u102)
(define-constant ERR-INVALID-PARTY u103)
(define-constant ERR-NO-ESCROW u104)
(define-constant ERR-ALREADY-CLAIMED u105)
(define-constant ERR-INVALID-CERT u106)
(define-constant ERR-INVALID-BATCH u107)
(define-constant ERR-INSUFFICIENT-FUNDS u108)
(define-constant ERR-EXPIRATION u109)
(define-constant ERR-MAX-PREMIUM u110)
(define-constant ERR-INVALID-PERCENT u111)
(define-constant ERR-NO-PREMIUM u112)
(define-constant ERR-AUDIT-FAILED u113)
(define-constant ERR-DISPUTE-ACTIVE u114)
(define-constant ERR-METADATA-TOO-LONG u115)

;; Constants for system limits
(define-constant MAX-PREMIUM-PERCENT u20) ;; Max premium as % of base price
(define-constant ESCROW-EXPIRATION u144) ;; ~1 day in blocks
(define-constant MAX-METADATA-LEN u512)
(define-constant MIN-DEPOSIT-AMOUNT u1000000) ;; 1 STX in microstacks

;; Data variables
(define-data-var contract-owner principal tx-sender)
(define-data-var is-paused bool false)
(define-data-var total-distributed uint u0)
(define-data-var premium-rate uint u10) ;; Default 10% premium
(define-data-var admin-fee-rate uint u1) ;; 1% admin fee
(define-data-var dispute-window uint u72) ;; ~12 hours in blocks

;; Maps
(define-map escrows
  { escrow-id: uint }
  {
    buyer: principal,
    farmer: principal,
    batch-id: uint, ;; From ProductTracker
    cert-id: uint, ;; From CertificationIssuer
    base-amount: uint,
    premium-amount: uint,
    deposit-block: uint,
    claimed: bool,
    disputed: bool,
    metadata: (string-utf8 512)
  }
)

(define-map distributions
  { distribution-id: uint }
  {
    escrow-id: uint,
    farmer-amount: uint,
    admin-fee: uint,
    timestamp: uint,
    success: bool
  }
)

(define-map farmer-stats
  { farmer: principal }
  {
    total-earned: uint,
    total-premiums: uint,
    distribution-count: uint,
    last-distribution: uint
  }
)

(define-map buyer-stats
  { buyer: principal }
  {
    total-spent: uint,
    purchase-count: uint,
    last-purchase: uint
  }
)

(define-map audit-logs
  { log-id: uint }
  {
    event-type: (string-ascii 32),
    initiator: principal,
    details: (string-utf8 256),
    timestamp: uint
  }
)

(define-data-var log-counter uint u0)
(define-data-var escrow-counter uint u0)
(define-data-var distribution-counter uint u0)

;; Private functions
(define-private (is-contract-owner (caller principal))
  (is-eq caller (var-get contract-owner))
)

(define-private (is-valid-amount (amount uint))
  (and (> amount u0) (>= amount MIN-DEPOSIT-AMOUNT))
)

(define-private (calculate-premium (base uint))
  (* base (var-get premium-rate) u100)
)

(define-private (calculate-admin-fee (total uint))
  (/ (* total (var-get admin-fee-rate)) u100)
)

(define-private (log-event (event-type (string-ascii 32)) (details (string-utf8 256)))
  (let ((log-id (+ (var-get log-counter) u1)))
    (map-set audit-logs {log-id: log-id}
      {
        event-type: event-type,
        initiator: tx-sender,
        details: details,
        timestamp: block-height
      }
    )
    (var-set log-counter log-id)
    (print { event: event-type, id: log-id })
    log-id
  )
)

(define-private (check-certification (cert-id uint))
  ;; Mock: In real, call CertificationIssuer.get-cert-details
  ;; Assume returns (some {valid: bool}) or none
  (ok true) ;; For simulation
)

(define-private (check-batch (batch-id uint))
  ;; Mock: Call ProductTracker.get-batch-status
  ;; Assume returns (ok {sold: bool})
  (ok {sold: true})
)

(define-private (transfer-stx (amount uint) (recipient principal))
  (as-contract (try! (stx-transfer? amount tx-sender recipient)))
  (ok true)
)

;; Public functions
(define-public (deposit-funds 
  (farmer principal) 
  (batch-id uint) 
  (cert-id uint) 
  (base-amount uint) 
  (metadata (string-utf8 512)))
  (let
    (
      (buyer tx-sender)
      (premium (calculate-premium base-amount))
      (total-deposit (+ base-amount premium))
      (escrow-id (+ (var-get escrow-counter) u1))
    )
    (asserts! (not (var-get is-paused)) (err ERR-PAUSED))
    (asserts! (is-valid-amount total-deposit) (err ERR-INVALID-AMOUNT))
    (asserts! (not (is-eq buyer farmer)) (err ERR-INVALID-PARTY))
    (asserts! (<= (len metadata) MAX-METADATA-LEN) (err ERR-METADATA-TOO-LONG))
    (try! (check-certification cert-id))
    (try! (stx-transfer? total-deposit tx-sender (as-contract tx-sender)))
    (map-set escrows {escrow-id: escrow-id}
      {
        buyer: buyer,
        farmer: farmer,
        batch-id: batch-id,
        cert-id: cert-id,
        base-amount: base-amount,
        premium-amount: premium,
        deposit-block: block-height,
        claimed: false,
        disputed: false,
        metadata: metadata
      }
    )
    (var-set escrow-counter escrow-id)
    (log-event "DEPOSIT" (concat "Escrow " (int-to-utf8 escrow-id)))
    (let
      ((buyer-stat (default-to {total-spent: u0, purchase-count: u0, last-purchase: u0} (map-get? buyer-stats {buyer: buyer}))))
      (map-set buyer-stats {buyer: buyer}
        {
          total-spent: (+ (get total-spent buyer-stat) total-deposit),
          purchase-count: (+ (get purchase-count buyer-stat) u1),
          last-purchase: block-height
        }
      )
    )
    (ok escrow-id)
  )
)

(define-public (claim-distribution (escrow-id uint))
  (let
    (
      (escrow (unwrap! (map-get? escrows {escrow-id: escrow-id}) (err ERR-NO-ESCROW)))
      (farmer tx-sender)
      (base (get base-amount escrow))
      (premium (get premium-amount escrow))
      (total-farmer (+ base premium))
      (admin-fee (calculate-admin-fee total-farmer))
      (net-farmer (- total-farmer admin-fee))
      (dist-id (+ (var-get distribution-counter) u1))
      (batch-status (try! (check-batch (get batch-id escrow))))
    )
    (asserts! (not (var-get is-paused)) (err ERR-PAUSED))
    (asserts! (is-eq farmer (get farmer escrow)) (err ERR-UNAUTHORIZED))
    (asserts! (not (get claimed escrow)) (err ERR-ALREADY-CLAIMED))
    (asserts! (not (get disputed escrow)) (err ERR-DISPUTE-ACTIVE))
    (asserts! (< (+ (get deposit-block escrow) ESCROW-EXPIRATION) block-height) (err ERR-EXPIRATION))
    (asserts! (get sold batch-status) (err ERR-INVALID-BATCH))
    (try! (transfer-stx net-farmer farmer))
    (try! (transfer-stx admin-fee (var-get contract-owner)))
    (map-set escrows {escrow-id: escrow-id} (merge escrow {claimed: true}))
    (map-set distributions {distribution-id: dist-id}
      {
        escrow-id: escrow-id,
        farmer-amount: net-farmer,
        admin-fee: admin-fee,
        timestamp: block-height,
        success: true
      }
    )
    (var-set distribution-counter dist-id)
    (var-set total-distributed (+ (var-get total-distributed) net-farmer))
    (log-event "DISTRIBUTION" (concat "Dist " (int-to-utf8 dist-id)))
    (let
      ((farmer-stat (default-to {total-earned: u0, total-premiums: u0, distribution-count: u0, last-distribution: u0} (map-get? farmer-stats {farmer: farmer}))))
      (map-set farmer-stats {farmer: farmer}
        {
          total-earned: (+ (get total-earned farmer-stat) net-farmer),
          total-premiums: (+ (get total-premiums farmer-stat) premium),
          distribution-count: (+ (get distribution-count farmer-stat) u1),
          last-distribution: block-height
        }
      )
    )
    (ok dist-id)
  )
)

(define-public (initiate-dispute (escrow-id uint) (reason (string-utf8 256)))
  (let ((escrow (unwrap! (map-get? escrows {escrow-id: escrow-id}) (err ERR-NO-ESCROW))))
    (asserts! (or (is-eq tx-sender (get buyer escrow)) (is-eq tx-sender (get farmer escrow))) (err ERR-UNAUTHORIZED))
    (asserts! (not (get disputed escrow)) (err ERR-DISPUTE-ACTIVE))
    (asserts! (< (- block-height (get deposit-block escrow)) (var-get dispute-window)) (err ERR-EXPIRATION))
    (map-set escrows {escrow-id: escrow-id} (merge escrow {disputed: true}))
    (log-event "DISPUTE" reason)
    (ok true)
  )
)

(define-public (resolve-dispute (escrow-id uint) (resolve-to-farmer bool))
  (let ((escrow (unwrap! (map-get? escrows {escrow-id: escrow-id}) (err ERR-NO-ESCROW))))
    (asserts! (is-contract-owner tx-sender) (err ERR-UNAUTHORIZED))
    (asserts! (get disputed escrow) (err ERR-NO-ESCROW))
    (map-set escrows {escrow-id: escrow-id} (merge escrow {disputed: false}))
    (if resolve-to-farmer
      (try! (claim-distribution escrow-id)) ;; Auto-claim if resolved to farmer
      (begin
        (try! (as-contract (stx-transfer? (+ (get base-amount escrow) (get premium-amount escrow)) tx-sender (get buyer escrow))))
        (log-event "REFUND" "Dispute resolved to buyer")
      )
    )
    (ok true)
  )
)

(define-public (set-premium-rate (new-rate uint))
  (begin
    (asserts! (is-contract-owner tx-sender) (err ERR-UNAUTHORIZED))
    (asserts! (<= new-rate MAX-PREMIUM-PERCENT) (err ERR-MAX-PREMIUM))
    (var-set premium-rate new-rate)
    (log-event "CONFIG_UPDATE" (concat "Premium rate to " (int-to-ascii new-rate)))
    (ok true)
  )
)

(define-public (set-admin-fee-rate (new-rate uint))
  (begin
    (asserts! (is-contract-owner tx-sender) (err ERR-UNAUTHORIZED))
    (asserts! (<= new-rate u5) (err ERR-INVALID-PERCENT))
    (var-set admin-fee-rate new-rate)
    (log-event "CONFIG_UPDATE" (concat "Admin fee to " (int-to-ascii new-rate)))
    (ok true)
  )
)

(define-public (pause-contract)
  (begin
    (asserts! (is-contract-owner tx-sender) (err ERR-UNAUTHORIZED))
    (var-set is-paused true)
    (log-event "PAUSE" "Contract paused")
    (ok true)
  )
)

(define-public (unpause-contract)
  (begin
    (asserts! (is-contract-owner tx-sender) (err ERR-UNAUTHORIZED))
    (var-set is-paused false)
    (log-event "UNPAUSE" "Contract unpaused")
    (ok true)
  )
)

(define-public (transfer-ownership (new-owner principal))
  (begin
    (asserts! (is-contract-owner tx-sender) (err ERR-UNAUTHORIZED))
    (var-set contract-owner new-owner)
    (log-event "OWNERSHIP_TRANSFER" (principal-to-string new-owner))
    (ok true)
  )
)

;; Read-only functions
(define-read-only (get-escrow-details (escrow-id uint))
  (map-get? escrows {escrow-id: escrow-id})
)

(define-read-only (get-distribution-details (dist-id uint))
  (map-get? distributions {distribution-id: dist-id})
)

(define-read-only (get-farmer-stats (farmer principal))
  (map-get? farmer-stats {farmer: farmer})
)

(define-read-only (get-buyer-stats (buyer principal))
  (map-get? buyer-stats {buyer: buyer})
)

(define-read-only (get-audit-log (log-id uint))
  (map-get? audit-logs {log-id: log-id})
)

(define-read-only (get-contract-balance)
  (as-contract (ok (stx-get-balance tx-sender)))
)

(define-read-only (get-total-distributed)
  (ok (var-get total-distributed))
)

(define-read-only (get-premium-rate)
  (ok (var-get premium-rate))
)

(define-read-only (get-admin-fee-rate)
  (ok (var-get admin-fee-rate))
)

(define-read-only (get-contract-owner)
  (ok (var-get contract-owner))
)

(define-read-only (get-is-paused)
  (ok (var-get is-paused))
)

(define-read-only (get-escrow-counter)
  (ok (var-get escrow-counter))
)

(define-read-only (get-distribution-counter)
  (ok (var-get distribution-counter))
)

(define-read-only (get-log-counter)
  (ok (var-get log-counter))
)