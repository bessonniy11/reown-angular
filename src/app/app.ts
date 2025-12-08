import { CommonModule } from '@angular/common';
import { Component, computed, signal, effect } from '@angular/core'; // Import 'effect'
import { FormsModule } from '@angular/forms';
import { AppKitService } from './services/appkit.service';

@Component({
  selector: 'app-root',
  imports: [CommonModule, FormsModule],
  templateUrl: './app.html',
  styleUrl: './app.css'
})
export class App {
  /**
   * The recipient address for payments (test address).
   */
  recipientAddress = '0x9aF40e8Bc9Aa76BA7802677c10f125F073f228cF'; // test address
  /**
   * A signal indicating whether a payment is currently in progress.
   */
  readonly isPaying = signal(false);
  /**
   * A signal representing the status of the last payment, either 'success', 'error', or null.
   */
  readonly paymentStatus = signal<'success' | 'error' | null>(null);
  /**
   * A signal holding any error message associated with a payment failure.
   */
  readonly errorMessage = signal<string | null>(null);

  /**
   * A signal that, when set to a number (amount), indicates that the network selection dropdown
   * should be shown for that specific payment amount. `null` means no dropdown is open.
   */
  readonly showNetworkDropdownForAmount = signal<number | null>(null);
  /**
   * A signal holding the currently selected network for payments. Defaults to 'baseETH'.
   */
  readonly selectedNetwork = signal<string>('baseETH'); // Default network

  /**
   * An array of available network keys for payment, used to populate the network selection dropdown.
   */
  availableNetworks = [
    'baseETH',
    'baseUSDC',
    'ethereumUSDC',
    'ethereumUSDT',
    'optimismUSDC',
    'optimismUSDT',
    'arbitrumUSDC',
    'arbitrumUSDT',
    'polygonUSDC',
    'polygonUSDT',
  ];

  /**
   * Constructs the `App` component and initializes reactive effects.
   * @param {AppKitService} appKitService - The service for interacting with AppKit functionalities.
   */
  constructor(public readonly appKitService: AppKitService) {
    /**
     * Effect to react to the wallet connection status from `appKitService`.
     * If the wallet disconnects, it resets `isPaying` and `showNetworkDropdownForAmount` states.
     */
    effect(() => {
      if (!this.appKitService.walletConnected()) {
        console.log('App Effect (wallet): Wallet disconnected, resetting payment state.');
        this.isPaying.set(false);
        this.showNetworkDropdownForAmount.set(null);
        // Stop ETH rate polling if wallet disconnects
        this.appKitService.stopFetchingEthRate();
      }
    });

    /**
     * Effect to react to the AppKit modal's open/close status from `appKitService`.
     * If the modal closes while a payment was in progress, it resets the payment state.
     */
    effect(() => {
      const modalCurrentlyOpen = this.appKitService.isModalOpen();
      const paymentInProgress = this.isPaying();

      console.log('App Effect (modal): Modal open state changed:', modalCurrentlyOpen, 'isPaying:', paymentInProgress);

      // If modal is closed AND payment was in progress, reset payment state
      if (!modalCurrentlyOpen && paymentInProgress) {
        console.log('App Effect (modal): Modal closed while payment in progress, resetting payment state.');
        this.isPaying.set(false);
        this.showNetworkDropdownForAmount.set(null);
        // Stop ETH rate polling if modal closes during payment
        this.appKitService.stopFetchingEthRate();
      }
    });

    // Effect to start/stop ETH rate polling based on selected network
    effect(() => {
      const currentNetwork = this.selectedNetwork();
      if (currentNetwork.includes('ETH')) {
        this.appKitService.startFetchingEthRate();
      } else {
        this.appKitService.stopFetchingEthRate();
      }
    });
  }

  /**
   * Toggles the visibility of the network selection dropdown for a given amount.
   * If the wallet is connected, it bypasses the dropdown and initiates payment directly.
   * @param {number} amount - The payment amount for which to toggle the dropdown.
   */
  toggleNetworkDropdown(amount: number): void {
    if (this.appKitService.walletConnected()) {
      // If wallet is connected, prevent opening dropdown and proceed to pay
      // Ensure ETH rate polling is active if selected network is ETH
      if (this.selectedNetwork().includes('ETH')) {
        this.appKitService.startFetchingEthRate();
      } else {
        this.appKitService.stopFetchingEthRate();
      }
      this.pay(amount, this.recipientAddress.trim(), this.selectedNetwork());
      return;
    }

    if (this.showNetworkDropdownForAmount() === amount) {
      this.showNetworkDropdownForAmount.set(null); // Close if already open for this amount
    } else {
      this.showNetworkDropdownForAmount.set(amount); // Open for this amount
    }
  }

  /**
   * Selects a network from the dropdown and initiates a payment.
   * @param {number} amount - The payment amount.
   * @param {string} network - The selected network key (e.g., 'baseETH').
   */
  selectNetwork(amount: number, network: string): void {
    this.selectedNetwork.set(network);
    this.showNetworkDropdownForAmount.set(null); // Close dropdown

    // Manage ETH rate polling based on selected network
    if (network.includes('ETH')) {
      this.appKitService.startFetchingEthRate();
    } else {
      this.appKitService.stopFetchingEthRate();
    }

    this.pay(amount, this.recipientAddress.trim(), network); // Initiate payment with selected network
  }

  /**
   * Checks if the network selection dropdown is currently open for a specific amount.
   * @param {number} amount - The payment amount to check.
   * @returns {boolean} - `true` if the dropdown is open for the given amount, `false` otherwise.
   */
  isNetworkSelectedForAmount(amount: number): boolean {
    return this.showNetworkDropdownForAmount() === amount;
  }

  /**
   * Initiates a payment process using the AppKit service.
   * Handles payment status, error messages, and applies a test amount for specific networks.
   * @param {number} amount - The original payment amount.
   * @param {string} recipient - The recipient's wallet address.
   * @param {string} network - The selected network key for the payment.
   * @returns {Promise<void>}
   */
  async pay(amount: number, recipient: string, network: string): Promise<void> {
    if (!recipient) {
      this.paymentStatus.set('error');
      this.errorMessage.set('Please specify a recipient address');
      return;
    }

    this.isPaying.set(true);
    this.paymentStatus.set(null);
    this.errorMessage.set(null);

    // Apply a test amount for USDT and USDC networks.
    let actualAmount = amount;
    if (network.includes('ETH')) {
      const ethToUsdRate = this.appKitService.ethToUsdRate();
      if (ethToUsdRate) {
        // Convert USD to ETH and round to 6 decimal places for display and practical use
        actualAmount = parseFloat((amount / ethToUsdRate).toFixed(6));
        console.log(`Converted ${amount} USD to ${actualAmount} ETH using rate ${ethToUsdRate}`);
      } else {
        // Prevent payment if ETH rate is not available
        this.paymentStatus.set('error');
        this.errorMessage.set('ETH to USD rate not available. Please try again.');
        this.isPaying.set(false); // Ensure payment state is reset
        return; // Stop the payment process
      }
    }

    try {
      const { success, result, error } = await this.appKitService.pay(actualAmount, recipient, network);

      if (success) {
        console.log('Payment successful:', result);
        this.paymentStatus.set('success');
      } else {
        console.error('Payment error:', error);
        this.paymentStatus.set('error');
        this.errorMessage.set(error ?? 'Unknown payment error');
      }
    } catch (error) {
      console.error('Payment failed:', error);
      this.paymentStatus.set('error');
      this.errorMessage.set(error instanceof Error ? error.message : 'Failed to process payment');
    } finally {
      this.isPaying.set(false);
    }
  }

  /**
   * Returns a user-friendly display name for a given network key.
   * @param {string} networkKey - The internal network key (e.g., 'baseETH').
   * @returns {string} - The display name for the network.
   */
  getNetworkDisplayName(networkKey: string): string {
    // Simple conversion for display, can be enhanced with a map or translation
    switch (networkKey) {
      case 'baseETH': return 'Base ETH';
      case 'baseUSDC': return 'Base USDC';
      case 'ethereumUSDC': return 'Ethereum USDC';
      case 'ethereumUSDT': return 'Ethereum USDT';
      case 'optimismUSDC': return 'Optimism USDC';
      case 'optimismUSDT': return 'Optimism USDT';
      case 'arbitrumUSDC': return 'Arbitrum USDC';
      case 'arbitrumUSDT': return 'Arbitrum USDT';
      case 'polygonUSDC': return 'Polygon USDC';
      case 'polygonUSDT': return 'Polygon USDT';
      default: return networkKey;
    }
  }
}
