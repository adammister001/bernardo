/**
 * Donation Platform - Frontend Controller
 * Handles user interactions and payment flow
 */

(function() {
  'use strict';

  // Configuration
  const CONFIG = {
    storageKey: 'donor_params_2025',
    apiEndpoint: '/api/generate',
    statusEndpoint: '/api/status',
    autoCloseDelay: 5000,
    errorMessages: {
      invalid: '❌ Valor inválido.',
      processing: '❌ Erro ao processar. Tente novamente.',
      clipboard: '❌ Falha ao copiar. Selecione manualmente.',
      codeUnavailable: '❌ Código não disponível.'
    }
  };

  // DOM Elements Registry
  const UI = {
    modal: document.getElementById('payment-modal'),
    backdrop: null,
    closeButton: document.getElementById('close-modal-btn'),
    amountDisplay: document.getElementById('payment-amount'),
    statusDisplay: document.getElementById('payment-status'),
    qrContainer: document.getElementById('qr-code-area'),
    codeInput: document.getElementById('pix-code-field'),
    copyButton: document.getElementById('copy-btn'),
    successView: document.getElementById('success-screen'),
    processingView: document.getElementById('main-screen'),
    donationButtons: document.querySelectorAll('.donation-btn')
  };

  UI.backdrop = UI.modal ? UI.modal.querySelector('.backdrop-overlay') : null;

  // State management
  const State = {
    connection: null,
    currentTxId: null,
    isProcessing: false
  };

  // URL Parameters Extraction and Storage
  const ParamsManager = {
    extract() {
      const queryParams = new URLSearchParams(window.location.search);
      const extracted = {
        source_ref: queryParams.get('src') || null,
        tracking_key: queryParams.get('sck') || null,
        utm_source: queryParams.get('utm_source'),
        utm_campaign: queryParams.get('utm_campaign'),
        utm_medium: queryParams.get('utm_medium'),
        utm_content: queryParams.get('utm_content'),
        utm_term: queryParams.get('utm_term')
      };
      this.save(extracted);
      return extracted;
    },

    save(data) {
      try {
        localStorage.setItem(CONFIG.storageKey, JSON.stringify(data));
      } catch (e) {
        console.warn('Storage unavailable:', e);
      }
    },

    retrieve() {
      try {
        const cached = localStorage.getItem(CONFIG.storageKey);
        return cached ? JSON.parse(cached) : {};
      } catch (e) {
        console.warn('Storage read failed:', e);
        return {};
      }
    }
  };

  // Modal Controller
  const ModalController = {
    open() {
      if (!UI.modal) return;
      UI.modal.style.display = 'flex';
      UI.modal.setAttribute('aria-hidden', 'false');
      document.body.style.overflow = 'hidden';
    },

    close() {
      if (!UI.modal) return;
      UI.modal.setAttribute('aria-hidden', 'true');
      document.body.style.overflow = '';
      
      setTimeout(() => {
        UI.modal.style.display = 'none';
        this.reset();
      }, 300);

      if (State.connection) {
        State.connection.close();
        State.connection = null;
      }

      UI.donationButtons.forEach(btn => btn.disabled = false);
    },

    reset() {
      if (UI.statusDisplay) {
        UI.statusDisplay.textContent = '';
        UI.statusDisplay.style.color = '';
        UI.statusDisplay.style.fontSize = '';
      }
      if (UI.qrContainer) UI.qrContainer.innerHTML = '';
      if (UI.codeInput) UI.codeInput.value = '';
      if (UI.processingView) UI.processingView.style.display = 'block';
      if (UI.successView) UI.successView.style.display = 'none';
      State.currentTxId = null;
      State.isProcessing = false;
    }
  };

  // Payment Transaction Handler
  const PaymentHandler = {
    async process(amountInReais) {
      const marketingData = ParamsManager.retrieve();
      
      if (UI.amountDisplay) {
        UI.amountDisplay.textContent = `R$ ${amountInReais},00`;
      }
      
      ModalController.open();
      State.isProcessing = true;

      try {
        console.log('🔵 Enviando requisição PIX:', {
          amount_cents: amountInReais * 100,
          utm_params: marketingData
        });

        const response = await fetch(CONFIG.apiEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount_cents: amountInReais * 100,
            utm_params: marketingData,
            metadata: 'platform_v3'
          })
        });

        console.log('🔵 Resposta recebida:', response.status);

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          console.error('❌ Erro do servidor:', errorData);
          const errorMsg = typeof errorData.error === 'object' 
            ? JSON.stringify(errorData.error) 
            : errorData.error || errorData.message || `HTTP ${response.status}`;
          throw new Error(errorMsg);
        }

        const result = await response.json();
        console.log('🔵 Dados recebidos:', result);

        if (!result.ok || !result.data) {
          console.error('❌ Estrutura inválida:', result);
          throw new Error('Resposta do servidor inválida');
        }

        console.log('✅ PIX gerado com sucesso:', result.data.id);
        this.handleSuccess(result.data);

      } catch (error) {
        console.error('❌ Payment error:', error);
        alert(`❌ Erro: ${error.message}`);
        ModalController.close();
        State.isProcessing = false;
      }
    },

    handleSuccess(data) {
      const { id, pixCode, pixSvg } = data;

      if (!id || !pixCode) {
        throw new Error('Incomplete transaction data');
      }

      State.currentTxId = id;

      // Render QR Code
      if (pixSvg && UI.qrContainer) {
        UI.qrContainer.innerHTML = pixSvg;
      } else if (pixCode && UI.qrContainer && typeof QRCode !== 'undefined') {
        UI.qrContainer.innerHTML = '';
        QRCode.toCanvas(pixCode, { width: 200 }, (error, canvas) => {
          if (error) {
            console.error('QR generation failed:', error);
            UI.qrContainer.innerHTML = '<p style="color:#d32f2f;padding:1rem;font-size:0.8rem">Erro ao gerar QR Code</p>';
          } else {
            UI.qrContainer.appendChild(canvas);
          }
        });
      }

      if (UI.codeInput) {
        UI.codeInput.value = pixCode;
      }

      StatusMonitor.start(id);
      State.isProcessing = false;
    }
  };

  // Real-time Status Monitor via SSE
  const StatusMonitor = {
    start(transactionId) {
      this.stop();

      State.connection = new EventSource(`${CONFIG.statusEndpoint}/${transactionId}`);

      State.connection.onmessage = (event) => {
        try {
          const update = JSON.parse(event.data);

          if (update.status === 'paid') {
            this.handlePaymentConfirmed();
          }
        } catch (error) {
          console.error('Status parse error:', error);
        }
      };

      State.connection.onerror = (error) => {
        console.error('SSE connection error:', error);
        this.stop();
      };
    },

    stop() {
      if (State.connection) {
        State.connection.close();
        State.connection = null;
      }
    },

    handlePaymentConfirmed() {
      // Trigger conversion pixel
      this.fireConversionEvent();

      // Show success screen
      if (UI.processingView) UI.processingView.style.display = 'none';
      if (UI.successView) UI.successView.style.display = 'block';

      this.stop();

      // Auto-close
      setTimeout(() => {
        ModalController.close();
      }, CONFIG.autoCloseDelay);
    },

    fireConversionEvent() {
      try {
        if (typeof utmify !== 'function' || !UI.amountDisplay) return;
        
        const amountValue = parseInt(UI.amountDisplay.textContent.replace(/[^\d]/g, '')) || 0;
        
        utmify('event', 'Purchase', {
          currency: 'BRL',
          value: amountValue
        });
      } catch (error) {
        // Silent fail - non-critical
      }
    }
  };

  // Clipboard Manager
  const ClipboardManager = {
    async copy(text) {
      if (!text) {
        alert(CONFIG.errorMessages.codeUnavailable);
        return;
      }

      try {
        await navigator.clipboard.writeText(text);
        this.showFeedback();
      } catch (error) {
        console.error('Clipboard error:', error);
        alert(CONFIG.errorMessages.clipboard);
        if (UI.codeInput) UI.codeInput.select();
      }
    },

    showFeedback() {
      if (!UI.copyButton) return;
      
      const originalContent = UI.copyButton.innerHTML;
      UI.copyButton.innerHTML = '<span>✅ COPIADO!</span>';
      
      setTimeout(() => {
        UI.copyButton.innerHTML = originalContent;
      }, 2500);
    }
  };

  // Navigation Helper
  const NavigationHelper = {
    setupSmoothScroll() {
      document.querySelectorAll('a[href^="#"]').forEach(link => {
        link.addEventListener('click', (e) => {
          e.preventDefault();
          const targetId = link.getAttribute('href');
          const targetEl = document.querySelector(targetId);
          
          if (targetEl) {
            targetEl.scrollIntoView({
              behavior: 'smooth',
              block: 'start'
            });
          }
        });
      });
    }
  };

  // Event Bindings
  const EventBinder = {
    init() {
      this.bindModalControls();
      this.bindDonationButtons();
      this.bindClipboard();
      this.bindKeyboard();
      NavigationHelper.setupSmoothScroll();
    },

    bindModalControls() {
      if (UI.closeButton) {
        UI.closeButton.addEventListener('click', () => ModalController.close());
      }
      if (UI.backdrop) {
        UI.backdrop.addEventListener('click', () => ModalController.close());
      }
    },

    bindDonationButtons() {
      UI.donationButtons.forEach(button => {
        button.addEventListener('click', async () => {
          const amount = parseInt(button.dataset.value);
          
          if (!amount || isNaN(amount)) {
            alert(CONFIG.errorMessages.invalid);
            return;
          }

          UI.donationButtons.forEach(btn => btn.disabled = true);

          try {
            await PaymentHandler.process(amount);
          } catch (error) {
            console.error('Donation processing failed:', error);
            alert(CONFIG.errorMessages.processing);
            UI.donationButtons.forEach(btn => btn.disabled = false);
          }
        });
      });
    },

    bindClipboard() {
      if (UI.copyButton) {
        UI.copyButton.addEventListener('click', () => {
          ClipboardManager.copy(UI.codeInput ? UI.codeInput.value : '');
        });
      }
    },

    bindKeyboard() {
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && UI.modal && UI.modal.getAttribute('aria-hidden') === 'false') {
          ModalController.close();
        }
      });
    }
  };

  // Application Initialization
  function initialize() {
    ParamsManager.extract();
    EventBinder.init();
  }

  // Auto-initialize when DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
  } else {
    initialize();
  }

})();
