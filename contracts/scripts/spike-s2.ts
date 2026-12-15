import fs from "fs";
import path from "path";
import { ethers, fhevm, network } from "hardhat";
import { log } from "./lib/match";

// Spike S2: Zama's confidential test wrapper on Sepolia (cUSDTMock).
// Mint the underlying test ERC-20, wrap it, make a contract an operator, let it pull a stake,
// and check the "all of it arrived" flag by public decryption. Then try to pull more than the
// balance and check that the flag is false (ERC-7984 transfers 0 instead of reverting).
// Writes public facts to deployments/spike-s2.<network>.json at the repository root.

const WRAPPER = "0x4E7B06D78965594eB5EF5414c357ca21E1554491"; // cUSDTMock
const UNDERLYING = "0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0";

const ERC20 = [
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
];
const WRAPPER_ABI = [
  "function wrap(address to, uint256 amount)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function rate() view returns (uint256)",
  "function setOperator(address operator, uint48 until)",
  "function isOperator(address holder, address spender) view returns (bool)",
  "function confidentialBalanceOf(address) view returns (bytes32)",
];

async function publicFlag(handle: string): Promise<boolean> {
  const started = Date.now();
  let last = "";
  while (Date.now() - started < 600_000) {
    try {
      const res = await fhevm.publicDecrypt([handle]);
      return Boolean(res.clearValues[handle as `0x${string}`]);
    } catch (e) {
      last = (e as Error).message.slice(0, 160);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error(`public decryption timed out: ${last}`);
}

async function main(): Promise<void> {
  await fhevm.initializeCLIApi();
  const [a] = await ethers.getSigners();
  const me = await a.getAddress();
  const underlying = new ethers.Contract(UNDERLYING, ERC20, a);
  const wrapper = new ethers.Contract(WRAPPER, WRAPPER_ABI, a);

  const uDec = Number(await underlying.decimals());
  const wDec = Number(await wrapper.decimals());
  const rate = (await wrapper.rate()) as bigint;
  log(`${await underlying.symbol()} decimals ${uDec}; ${await wrapper.symbol()} decimals ${wDec}, rate ${rate}`);

  // 1. Mint 200 test tokens and wrap them.
  const amount = 200n * 10n ** BigInt(uDec);
  await (await underlying.mint(me, amount)).wait();
  await (await underlying.approve(WRAPPER, amount)).wait();
  const wrapTx = await (await wrapper.wrap(me, amount)).wait();
  log(`minted and wrapped 200 (wrap gas ${wrapTx.gasUsed})`);

  // 2. Own balance by user decryption.
  const balanceOf = async (): Promise<bigint> => {
    const handle = (await wrapper.confidentialBalanceOf(me)) as string;
    const keypair = fhevm.generateKeypair();
    const start = Math.floor(Date.now() / 1000);
    const eip712 = fhevm.createEIP712(keypair.publicKey, [WRAPPER], start, 1);
    const signature = await a.signTypedData(
      eip712.domain,
      { UserDecryptRequestVerification: [...eip712.types.UserDecryptRequestVerification] },
      eip712.message,
    );
    const res = await fhevm.userDecrypt(
      [{ handle, contractAddress: WRAPPER }],
      keypair.privateKey,
      keypair.publicKey,
      signature,
      [WRAPPER],
      me,
      start,
      1,
    );
    return BigInt(res[handle as `0x${string}`] as bigint);
  };
  const before = await balanceOf();
  log(`confidential balance before: ${before}`);

  // 3. Deploy the spike contract, make it an operator for one hour, pull a 50-token stake.
  const spike = await (await ethers.getContractFactory("StakeSpike")).deploy();
  await spike.waitForDeployment();
  const spikeAddress = await spike.getAddress();
  const until = Math.floor(Date.now() / 1000) + 3600;
  await (await wrapper.setOperator(spikeAddress, until)).wait();
  log(`operator set: ${await wrapper.isOperator(me, spikeAddress)}`);

  const stake = 50n * 10n ** BigInt(wDec);
  const pullTx = await (await spike.pull(WRAPPER, stake)).wait();
  const okGood = await publicFlag(await spike.lastOk());
  const afterGood = await balanceOf();
  log(`pull 50: flag ${okGood}, balance ${afterGood}, gas ${pullTx?.gasUsed}`);

  // 4. Ask for more than the balance: no revert, the flag must be false, the balance unchanged.
  const tooMuch = afterGood + 1n;
  await (await spike.pull(WRAPPER, tooMuch)).wait();
  const okBad = await publicFlag(await spike.lastOk());
  const afterBad = await balanceOf();
  log(`pull balance+1: flag ${okBad}, balance ${afterBad}`);

  const pass = okGood && before - afterGood === stake && !okBad && afterBad === afterGood;
  const out = path.resolve(__dirname, `../../deployments/spike-s2.${network.name}.json`);
  fs.writeFileSync(
    out,
    JSON.stringify(
      {
        network: network.name,
        measuredAt: new Date().toISOString(),
        wrapper: WRAPPER,
        underlying: UNDERLYING,
        underlyingDecimals: uDec,
        wrapperDecimals: wDec,
        rate: rate.toString(),
        spikeContract: spikeAddress,
        wrapGas: wrapTx.gasUsed.toString(),
        pullGas: pullTx?.gasUsed.toString(),
        pullWithinBalance: { flag: okGood, moved: (before - afterGood).toString() },
        pullAboveBalance: { flag: okBad, moved: (afterGood - afterBad).toString() },
        pass,
      },
      null,
      2,
    ) + "\n",
  );
  log(`S2 ${pass ? "PASS" : "FAIL"}; wrote ${out}`);
  if (!pass) process.exitCode = 1;
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exitCode = 1;
});
