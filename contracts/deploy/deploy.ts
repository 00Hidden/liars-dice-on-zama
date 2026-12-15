import fs from "fs";
import path from "path";
import { DeployFunction } from "hardhat-deploy/types";
import { HardhatRuntimeEnvironment } from "hardhat/types";

// Deploys LiarsDice only. DiceHarness is test-only and is never deployed.
// Stakes: on Sepolia the game uses Zama's confidential test wrapper cUSDTMock;
// on local networks a test token is deployed first.
const SEPOLIA_TOKEN = {
  address: "0x4E7B06D78965594eB5EF5414c357ca21E1554491",
  symbol: "cUSDTMock",
  underlying: "0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0",
  decimals: 6,
};
// On Sepolia the public deployment record goes to the repository root: deployments/sepolia.json.
const func: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const { deployer } = await hre.getNamedAccounts();
  const { deploy } = hre.deployments;

  const tokenAddress =
    hre.network.name === "sepolia"
      ? SEPOLIA_TOKEN.address
      : (await deploy("TestStakeToken", { from: deployer, log: true })).address;

  const deployed = await deploy("LiarsDice", {
    from: deployer,
    args: [tokenAddress],
    log: true,
  });

  console.log(`LiarsDice: ${deployed.address}`);

  if (hre.network.name === "sepolia") {
    const receipt = deployed.receipt;
    const outFile = path.resolve(__dirname, "../../deployments/sepolia.json");
    const existing = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : {};
    const record = {
      ...existing,
      chainId: 11155111,
      StakeToken: SEPOLIA_TOKEN,
      LiarsDice: {
        address: deployed.address,
        deployBlock: receipt?.blockNumber ?? existing?.LiarsDice?.deployBlock ?? null,
        txHash: deployed.transactionHash ?? existing?.LiarsDice?.txHash ?? null,
        deployedAt:
          existing?.LiarsDice?.address === deployed.address ? existing.LiarsDice.deployedAt : new Date().toISOString(),
      },
    };
    fs.writeFileSync(outFile, JSON.stringify(record, null, 2) + "\n");
    console.log(`Wrote ${path.relative(process.cwd(), outFile)}`);
  }
};
export default func;
func.id = "deploy_liarsDice";
func.tags = ["LiarsDice"];
