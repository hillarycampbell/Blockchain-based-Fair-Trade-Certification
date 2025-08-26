import { describe, expect, it, vi, beforeEach } from "vitest";

// Interfaces for type safety
interface ClarityResponse<T> {
  ok: boolean;
  value: T | number; // number for error codes
}

interface EscrowRecord {
  buyer: string;
  farmer: string;
  batchId: number;
  certId: number;
  baseAmount: number;
  premiumAmount: number;
  depositBlock: number;
  claimed: boolean;
  disputed: boolean;
  metadata: string;
}

interface DistributionRecord {
  escrowId: number;
  farmerAmount: number;
  adminFee: number;
  timestamp: number;
  success: boolean;
}

interface FarmerStats {
  totalEarned: number;
  totalPremiums: number;
  distributionCount: number;
  lastDistribution: number;
}

interface BuyerStats {
  totalSpent: number;
  purchaseCount: number;
  lastPurchase: number;
}

interface AuditLog {
  eventType: string;
  initiator: string;
  details: string;
  timestamp: number;
}

interface ContractState {
  owner: string;
  isPaused: boolean;
  totalDistributed: number;
  premiumRate: number;
  adminFeeRate: number;
  disputeWindow: number;
  escrows: Map<number, EscrowRecord>;
  distributions: Map<number, DistributionRecord>;
  farmerStats: Map<string, FarmerStats>;
  buyerStats: Map<string, BuyerStats>;
  auditLogs: Map<number, AuditLog>;
  logCounter: number;
  escrowCounter: number;
  distributionCounter: number;
  contractBalance: number; // Simulated STX balance
  currentBlock: number; // Simulated block height
}

// Mock contract implementation
class PaymentDistributorMock {
  private state: ContractState = {
    owner: "deployer",
    isPaused: false,
    totalDistributed: 0,
    premiumRate: 10,
    adminFeeRate: 1,
    disputeWindow: 72,
    escrows: new Map(),
    distributions: new Map(),
    farmerStats: new Map(),
    buyerStats: new Map(),
    auditLogs: new Map(),
    logCounter: 0,
    escrowCounter: 0,
    distributionCounter: 0,
    contractBalance: 0,
    currentBlock: 1000, // Starting block
  };

  private ERR_UNAUTHORIZED = 100;
  private ERR_PAUSED = 101;
  private ERR_INVALID_AMOUNT = 102;
  private ERR_INVALID_PARTY = 103;
  private ERR_NO_ESCROW = 104;
  private ERR_ALREADY_CLAIMED = 105;
  private ERR_INVALID_CERT = 106;
  private ERR_INVALID_BATCH = 107;
  private ERR_INSUFFICIENT_FUNDS = 108;
  private ERR_EXPIRATION = 109;
  private ERR_MAX_PREMIUM = 110;
  private ERR_INVALID_PERCENT = 111;
  private ERR_NO_PREMIUM = 112;
  private ERR_AUDIT_FAILED = 113;
  private ERR_DISPUTE_ACTIVE = 114;
  private ERR_METADATA_TOO_LONG = 115;

  private MAX_PREMIUM_PERCENT = 20;
  private ESCROW_EXPIRATION = 144;
  private MAX_METADATA_LEN = 512;
  private MIN_DEPOSIT_AMOUNT = 1000000;

  // Simulate block advance
  private advanceBlock(blocks: number = 1) {
    this.state.currentBlock += blocks;
  }

  private isContractOwner(caller: string): boolean {
    return caller === this.state.owner;
  }

  private isValidAmount(amount: number): boolean {
    return amount > 0 && amount >= this.MIN_DEPOSIT_AMOUNT;
  }

  private calculatePremium(base: number): number {
    return (base * this.state.premiumRate) / 100;
  }

  private calculateAdminFee(total: number): number {
    return (total * this.state.adminFeeRate) / 100;
  }

  private logEvent(eventType: string, details: string): number {
    const logId = this.state.logCounter + 1;
    this.state.auditLogs.set(logId, {
      eventType,
      initiator: "tx-sender", // Mocked
      details,
      timestamp: this.state.currentBlock,
    });
    this.state.logCounter = logId;
    return logId;
  }

  // Mocked checkCertification
  private checkCertification(certId: number): ClarityResponse<boolean> {
    return { ok: true, value: true };
  }

  // Mocked checkBatch
  private checkBatch(batchId: number): ClarityResponse<{ sold: boolean }> {
    return { ok: true, value: { sold: true } };
  }

  // Mocked STX transfer (just adjusts simulated balance)
  private transferStx(amount: number, recipient: string): ClarityResponse<boolean> {
    if (this.state.contractBalance < amount) {
      return { ok: false, value: this.ERR_INSUFFICIENT_FUNDS };
    }
    this.state.contractBalance -= amount;
    // Simulate transfer to recipient (not tracking external balances)
    return { ok: true, value: true };
  }

  depositFunds(
    caller: string,
    farmer: string,
    batchId: number,
    certId: number,
    baseAmount: number,
    metadata: string
  ): ClarityResponse<number> {
    if (this.state.isPaused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const premium = this.calculatePremium(baseAmount);
    const totalDeposit = baseAmount + premium;
    if (!this.isValidAmount(totalDeposit)) {
      return { ok: false, value: this.ERR_INVALID_AMOUNT };
    }
    if (caller === farmer) {
      return { ok: false, value: this.ERR_INVALID_PARTY };
    }
    if (metadata.length > this.MAX_METADATA_LEN) {
      return { ok: false, value: this.ERR_METADATA_TOO_LONG };
    }
    const certCheck = this.checkCertification(certId);
    if (!certCheck.ok) {
      return certCheck;
    }
    // Simulate deposit: increase contract balance
    this.state.contractBalance += totalDeposit;
    const escrowId = this.state.escrowCounter + 1;
    this.state.escrows.set(escrowId, {
      buyer: caller,
      farmer,
      batchId,
      certId,
      baseAmount,
      premiumAmount: premium,
      depositBlock: this.state.currentBlock,
      claimed: false,
      disputed: false,
      metadata,
    });
    this.state.escrowCounter = escrowId;
    this.logEvent("DEPOSIT", `Escrow ${escrowId}`);
    const buyerStat = this.state.buyerStats.get(caller) ?? { totalSpent: 0, purchaseCount: 0, lastPurchase: 0 };
    this.state.buyerStats.set(caller, {
      totalSpent: buyerStat.totalSpent + totalDeposit,
      purchaseCount: buyerStat.purchaseCount + 1,
      lastPurchase: this.state.currentBlock,
    });
    return { ok: true, value: escrowId };
  }

  claimDistribution(caller: string, escrowId: number): ClarityResponse<number> {
    if (this.state.isPaused) {
      return { ok: false, value: this.ERR_PAUSED };
    }
    const escrow = this.state.escrows.get(escrowId);
    if (!escrow) {
      return { ok: false, value: this.ERR_NO_ESCROW };
    }
    if (caller !== escrow.farmer) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (escrow.claimed) {
      return { ok: false, value: this.ERR_ALREADY_CLAIMED };
    }
    if (escrow.disputed) {
      return { ok: false, value: this.ERR_DISPUTE_ACTIVE };
    }
    if (this.state.currentBlock <= escrow.depositBlock + this.ESCROW_EXPIRATION) {
      return { ok: false, value: this.ERR_EXPIRATION };
    }
    const batchCheck = this.checkBatch(escrow.batchId);
    if (!batchCheck.ok || !batchCheck.value.sold) {
      return { ok: false, value: this.ERR_INVALID_BATCH };
    }
    const base = escrow.baseAmount;
    const premium = escrow.premiumAmount;
    const totalFarmer = base + premium;
    const adminFee = this.calculateAdminFee(totalFarmer);
    const netFarmer = totalFarmer - adminFee;
    const farmerTransfer = this.transferStx(netFarmer, caller);
    if (!farmerTransfer.ok) {
      return farmerTransfer;
    }
    const adminTransfer = this.transferStx(adminFee, this.state.owner);
    if (!adminTransfer.ok) {
      return adminTransfer;
    }
    escrow.claimed = true;
    this.state.escrows.set(escrowId, escrow);
    const distId = this.state.distributionCounter + 1;
    this.state.distributions.set(distId, {
      escrowId,
      farmerAmount: netFarmer,
      adminFee,
      timestamp: this.state.currentBlock,
      success: true,
    });
    this.state.distributionCounter = distId;
    this.state.totalDistributed += netFarmer;
    this.logEvent("DISTRIBUTION", `Dist ${distId}`);
    const farmerStat = this.state.farmerStats.get(caller) ?? { totalEarned: 0, totalPremiums: 0, distributionCount: 0, lastDistribution: 0 };
    this.state.farmerStats.set(caller, {
      totalEarned: farmerStat.totalEarned + netFarmer,
      totalPremiums: farmerStat.totalPremiums + premium,
      distributionCount: farmerStat.distributionCount + 1,
      lastDistribution: this.state.currentBlock,
    });
    return { ok: true, value: distId };
  }

  initiateDispute(caller: string, escrowId: number, reason: string): ClarityResponse<boolean> {
    const escrow = this.state.escrows.get(escrowId);
    if (!escrow) {
      return { ok: false, value: this.ERR_NO_ESCROW };
    }
    if (caller !== escrow.buyer && caller !== escrow.farmer) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (escrow.disputed) {
      return { ok: false, value: this.ERR_DISPUTE_ACTIVE };
    }
    if (this.state.currentBlock - escrow.depositBlock >= this.state.disputeWindow) {
      return { ok: false, value: this.ERR_EXPIRATION };
    }
    escrow.disputed = true;
    this.state.escrows.set(escrowId, escrow);
    this.logEvent("DISPUTE", reason);
    return { ok: true, value: true };
  }

  resolveDispute(caller: string, escrowId: number, resolveToFarmer: boolean): ClarityResponse<boolean> {
    if (!this.isContractOwner(caller)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    const escrow = this.state.escrows.get(escrowId);
    if (!escrow || !escrow.disputed) {
      return { ok: false, value: this.ERR_NO_ESCROW };
    }
    escrow.disputed = false;
    this.state.escrows.set(escrowId, escrow);
    if (resolveToFarmer) {
      const claimResult = this.claimDistribution(escrow.farmer, escrowId);
      if (!claimResult.ok) {
        return claimResult;
      }
    } else {
      const refundAmount = escrow.baseAmount + escrow.premiumAmount;
      const refundTransfer = this.transferStx(refundAmount, escrow.buyer);
      if (!refundTransfer.ok) {
        return refundTransfer;
      }
      this.logEvent("REFUND", "Dispute resolved to buyer");
    }
    return { ok: true, value: true };
  }

  setPremiumRate(caller: string, newRate: number): ClarityResponse<boolean> {
    if (!this.isContractOwner(caller)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (newRate > this.MAX_PREMIUM_PERCENT) {
      return { ok: false, value: this.ERR_MAX_PREMIUM };
    }
    this.state.premiumRate = newRate;
    this.logEvent("CONFIG_UPDATE", `Premium rate to ${newRate}`);
    return { ok: true, value: true };
  }

  setAdminFeeRate(caller: string, newRate: number): ClarityResponse<boolean> {
    if (!this.isContractOwner(caller)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    if (newRate > 5) {
      return { ok: false, value: this.ERR_INVALID_PERCENT };
    }
    this.state.adminFeeRate = newRate;
    this.logEvent("CONFIG_UPDATE", `Admin fee to ${newRate}`);
    return { ok: true, value: true };
  }

  pauseContract(caller: string): ClarityResponse<boolean> {
    if (!this.isContractOwner(caller)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.isPaused = true;
    this.logEvent("PAUSE", "Contract paused");
    return { ok: true, value: true };
  }

  unpauseContract(caller: string): ClarityResponse<boolean> {
    if (!this.isContractOwner(caller)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.isPaused = false;
    this.logEvent("UNPAUSE", "Contract unpaused");
    return { ok: true, value: true };
  }

  transferOwnership(caller: string, newOwner: string): ClarityResponse<boolean> {
    if (!this.isContractOwner(caller)) {
      return { ok: false, value: this.ERR_UNAUTHORIZED };
    }
    this.state.owner = newOwner;
    this.logEvent("OWNERSHIP_TRANSFER", newOwner);
    return { ok: true, value: true };
  }

  getEscrowDetails(escrowId: number): ClarityResponse<EscrowRecord | undefined> {
    return { ok: true, value: this.state.escrows.get(escrowId) };
  }

  getDistributionDetails(distId: number): ClarityResponse<DistributionRecord | undefined> {
    return { ok: true, value: this.state.distributions.get(distId) };
  }

  getFarmerStats(farmer: string): ClarityResponse<FarmerStats | undefined> {
    return { ok: true, value: this.state.farmerStats.get(farmer) };
  }

  getBuyerStats(buyer: string): ClarityResponse<BuyerStats | undefined> {
    return { ok: true, value: this.state.buyerStats.get(buyer) };
  }

  getAuditLog(logId: number): ClarityResponse<AuditLog | undefined> {
    return { ok: true, value: this.state.auditLogs.get(logId) };
  }

  getContractBalance(): ClarityResponse<number> {
    return { ok: true, value: this.state.contractBalance };
  }

  getTotalDistributed(): ClarityResponse<number> {
    return { ok: true, value: this.state.totalDistributed };
  }

  getPremiumRate(): ClarityResponse<number> {
    return { ok: true, value: this.state.premiumRate };
  }

  getAdminFeeRate(): ClarityResponse<number> {
    return { ok: true, value: this.state.adminFeeRate };
  }

  getContractOwner(): ClarityResponse<string> {
    return { ok: true, value: this.state.owner };
  }

  getIsPaused(): ClarityResponse<boolean> {
    return { ok: true, value: this.state.isPaused };
  }

  getEscrowCounter(): ClarityResponse<number> {
    return { ok: true, value: this.state.escrowCounter };
  }

  getDistributionCounter(): ClarityResponse<number> {
    return { ok: true, value: this.state.distributionCounter };
  }

  getLogCounter(): ClarityResponse<number> {
    return { ok: true, value: this.state.logCounter };
  }
}

// Test setup
const accounts = {
  deployer: "deployer",
  buyer: "buyer_1",
  farmer: "farmer_1",
  unauthorized: "unauth_1",
};

describe("PaymentDistributor Contract", () => {
  let contract: PaymentDistributorMock;

  beforeEach(() => {
    contract = new PaymentDistributorMock();
    vi.resetAllMocks();
  });

  it("should allow buyer to deposit funds", () => {
    const deposit = contract.depositFunds(
      accounts.buyer,
      accounts.farmer,
      1,
      1,
      10000000,
      "Test purchase"
    );
    expect(deposit).toEqual({ ok: true, value: 1 });
    const escrow = contract.getEscrowDetails(1);
    expect(escrow.value?.baseAmount).toBe(10000000);
    expect(escrow.value?.premiumAmount).toBe(1000000); // 10%
    expect(contract.getContractBalance()).toEqual({ ok: true, value: 11000000 });
    const buyerStats = contract.getBuyerStats(accounts.buyer);
    expect(buyerStats.value?.totalSpent).toBe(11000000);
  });

  it("should prevent deposit when paused", () => {
    contract.pauseContract(accounts.deployer);
    const deposit = contract.depositFunds(
      accounts.buyer,
      accounts.farmer,
      1,
      1,
      10000000,
      "Test"
    );
    expect(deposit).toEqual({ ok: false, value: 101 });
  });

  it("should allow farmer to claim distribution after expiration", () => {
    contract.depositFunds(accounts.buyer, accounts.farmer, 1, 1, 10000000, "Test");
    // Advance blocks beyond expiration
    (contract as any).advanceBlock(145);
    const claim = contract.claimDistribution(accounts.farmer, 1);
    expect(claim).toEqual({ ok: true, value: 1 });
    const dist = contract.getDistributionDetails(1);
    expect(dist.value?.farmerAmount).toBe(10890000); // 11000000 - 1% fee (110000)
    expect(contract.getTotalDistributed()).toEqual({ ok: true, value: 10890000 });
    const farmerStats = contract.getFarmerStats(accounts.farmer);
    expect(farmerStats.value?.totalEarned).toBe(10890000);
    expect(contract.getContractBalance()).toEqual({ ok: true, value: 0 });
  });

  it("should prevent claim before expiration", () => {
    contract.depositFunds(accounts.buyer, accounts.farmer, 1, 1, 10000000, "Test");
    const claim = contract.claimDistribution(accounts.farmer, 1);
    expect(claim).toEqual({ ok: false, value: 109 });
  });

  it("should allow initiating dispute within window", () => {
    contract.depositFunds(accounts.buyer, accounts.farmer, 1, 1, 10000000, "Test");
    const dispute = contract.initiateDispute(accounts.buyer, 1, "Invalid product");
    expect(dispute).toEqual({ ok: true, value: true });
    const escrow = contract.getEscrowDetails(1);
    expect(escrow.value?.disputed).toBe(true);
  });

  it("should allow owner to resolve dispute to farmer", () => {
    contract.depositFunds(accounts.buyer, accounts.farmer, 1, 1, 10000000, "Test");
    contract.initiateDispute(accounts.buyer, 1, "Test dispute");
    (contract as any).advanceBlock(145);
    const resolve = contract.resolveDispute(accounts.deployer, 1, true);
    expect(resolve).toEqual({ ok: true, value: true });
    const escrow = contract.getEscrowDetails(1);
    expect(escrow.value?.claimed).toBe(true);
    expect(escrow.value?.disputed).toBe(false);
  });

  it("should allow owner to resolve dispute to buyer (refund)", () => {
    contract.depositFunds(accounts.buyer, accounts.farmer, 1, 1, 10000000, "Test");
    contract.initiateDispute(accounts.buyer, 1, "Test dispute");
    const resolve = contract.resolveDispute(accounts.deployer, 1, false);
    expect(resolve).toEqual({ ok: true, value: true });
    expect(contract.getContractBalance()).toEqual({ ok: true, value: 0 });
    const escrow = contract.getEscrowDetails(1);
    expect(escrow.value?.disputed).toBe(false);
  });

  it("should allow owner to set premium rate", () => {
    const setRate = contract.setPremiumRate(accounts.deployer, 15);
    expect(setRate).toEqual({ ok: true, value: true });
    expect(contract.getPremiumRate()).toEqual({ ok: true, value: 15 });
  });

  it("should prevent non-owner from setting premium rate", () => {
    const setRate = contract.setPremiumRate(accounts.unauthorized, 15);
    expect(setRate).toEqual({ ok: false, value: 100 });
  });

  it("should prevent premium rate above max", () => {
    const setRate = contract.setPremiumRate(accounts.deployer, 25);
    expect(setRate).toEqual({ ok: false, value: 110 });
  });

  it("should allow owner to pause and unpause", () => {
    const pause = contract.pauseContract(accounts.deployer);
    expect(pause).toEqual({ ok: true, value: true });
    expect(contract.getIsPaused()).toEqual({ ok: true, value: true });

    const unpause = contract.unpauseContract(accounts.deployer);
    expect(unpause).toEqual({ ok: true, value: true });
    expect(contract.getIsPaused()).toEqual({ ok: true, value: false });
  });

  it("should transfer ownership", () => {
    const transfer = contract.transferOwnership(accounts.deployer, accounts.buyer);
    expect(transfer).toEqual({ ok: true, value: true });
    expect(contract.getContractOwner()).toEqual({ ok: true, value: accounts.buyer });
  });

  it("should log events correctly", () => {
    contract.depositFunds(accounts.buyer, accounts.farmer, 1, 1, 10000000, "Test");
    const log = contract.getAuditLog(1);
    expect(log.value?.eventType).toBe("DEPOSIT");
  });

  it("should prevent metadata too long", () => {
    const longMetadata = "a".repeat(513);
    const deposit = contract.depositFunds(
      accounts.buyer,
      accounts.farmer,
      1,
      1,
      10000000,
      longMetadata
    );
    expect(deposit).toEqual({ ok: false, value: 115 });
  });

  it("should prevent invalid amount deposit", () => {
    const deposit = contract.depositFunds(
      accounts.buyer,
      accounts.farmer,
      1,
      1,
      500000,
      "Test"
    );
    expect(deposit).toEqual({ ok: false, value: 102 });
  });
});